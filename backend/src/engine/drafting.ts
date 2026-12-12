import { id, log, now } from "@/db/store";
import { complete } from "@/integrations/claude";
import { addRule, recall, writingContext } from "@/integrations/imprint";
import { openFollowups } from "./followups";
import { overlap, similarity } from "./text";
import type { Channel, Lens, Person, Store, WhyItem } from "./types";
import { ownVoice } from "./voice";
import { notWatched } from "./watch";

const first = (p: Person) => p.displayName.split(" ")[0];
const CHANNEL_NAME: Partial<Record<Channel, string>> = { whatsapp: "WhatsApp", linkedin: "LinkedIn", slack: "Slack", gmail: "email" };

export function rulesFor(store: Store, person: Person): Lens[] {
  return store.lenses
    .filter((l) => l.active && l.scope === person.scope && !!l.sample === !!person.sample && !l.transform)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 12);
}

export function parseDraft(out: string): { message: string; rules: number[]; facts: number[] } {
  const json = out.match(/\{[\s\S]*\}/)?.[0];
  if (json)
    try {
      const v = JSON.parse(json) as { message?: unknown; rules_used?: unknown; facts_used?: unknown };
      if (typeof v.message === "string" && v.message.trim()) {
        const nums = (x: unknown) => (Array.isArray(x) ? x.map(Number).filter((n) => Number.isInteger(n) && n > 0) : []);
        return { message: v.message.trim(), rules: nums(v.rules_used), facts: nums(v.facts_used) };
      }
    } catch {}
  return { message: out.trim(), rules: [], facts: [] };
}

const words = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;

export function usualLength(store: Store, person: Person): { usual: number; most: number; n: number } | null {
  const sent = store.signals
    .filter((s) => s.personId === person.id && s.direction === "outbound" && s.channel !== "gcal" && s.channel !== "granola")
    .sort((a, b) => b.occurredAt - a.occurredAt)
    .slice(0, 30)
    .map((s) => words(s.rawText))
    .sort((a, b) => a - b);
  if (sent.length < 3) return null;
  const at = (q: number) => sent[Math.min(sent.length - 1, Math.floor(q * sent.length))];
  return { usual: Math.max(2, at(0.5)), most: Math.max(4, at(0.9)), n: sent.length };
}

export function tooLong(body: string, len: { usual: number; most: number } | null): boolean {
  return !!len && words(body) > Math.max(len.most * 1.5, len.most + 8);
}

export interface ContextDraft {
  body: string;
  why: WhyItem[];
  citedLensId?: string;
}

/** keepAll: the instruction carries the owner's own points (a rough note), so a long draft is not cut down to one point. */
export async function draftWithContext(store: Store, person: Person, instruction: string, channel: Channel, opts: { keepAll?: boolean; rules?: boolean } = {}): Promise<ContextDraft | null> {
  const email = channel === "gmail";
  const chat = store.signals
    .filter((s) => s.personId === person.id && s.channel !== "gcal" && s.channel !== "granola")
    .sort((a, b) => a.occurredAt - b.occurredAt)
    .slice(-12);
  const lastIn = [...chat].reverse().find((s) => s.direction !== "outbound");
  const where = CHANNEL_NAME[channel] ?? channel;
  const [fromDaemon, facts] = person.sample
    ? [null, []]
    : await Promise.all([writingContext(`Reply on ${where} to ${person.displayName}: ${(lastIn?.rawText ?? instruction).slice(0, 300)}`, person.displayName), recall(person.displayName)]);
  // Without the daemon on the owner's Mac (the hosted inbox), the style examples come from what they sent here.
  const ctx = fromDaemon ?? ownVoice(store, person, channel, new Set(chat.map((s) => s.id)));
  const rules = opts.rules === false ? [] : rulesFor(store, person);
  const promises = openFollowups(store, person.id).filter((f) => f.kind === "promise");
  const len = email ? null : usualLength(store, person);
  const me = store.owner.name || "the owner";
  const history = chat.map((s) => `${s.direction === "outbound" ? me : first(person)} (${s.channel}): ${s.rawText}`).join("\n");
  const system = [
    `Write ${me}'s next ${email ? "email" : `${where} message`} to ${person.displayName}.`,
    `Write it the way ${me} writes: same language, dialect and register they use in this chat, their usual length, no emoji unless they use them with this person, no em dashes.`,
    email ? `End with 'Best,' and '${me}' on the next line.` : "This is a chat message: no greeting line unless they use one, no sign-off.",
    // A rough note sets its own length (every point in it), and a short usual length made models hand the note back as it was.
    opts.keepAll
      ? `${me} gave you a rough note in shorthand. It is not the message: write it out as full, natural sentences ${me} would send (proper capitals, spelling, the small words the note leaves out), keeping it short. Never hand back the note as it is.`
      : len
        ? `${me}'s messages to ${first(person)} are usually about ${len.usual} words and rarely over ${len.most}. Keep it that long: answer the point, no extra proposals or recaps.`
        : "",
    `Never invent facts: what ${me} or their company does, plans, prices, numbers, dates, names or links come only from the text below. For anything else, leave a short [gap] for ${me} to fill, like [what we build] or [price].`,
    `Reply with JSON only: {\"message\": \"the message\", \"rules_used\": [numbers of ${me}'s rules you followed], \"facts_used\": [numbers of facts you used]}.`,
  ]
    .filter(Boolean)
    .join(" ");
  const about = [store.owner.company && `${me} works at ${store.owner.company}.`, store.owner.profileMd?.trim().slice(0, 1500)].filter(Boolean).join("\n");
  const user = [
    about ? `About ${me}:\n${about}` : "",
    ctx ? `How ${me} writes${fromDaemon ? " (from Imprint)" : ""}:\n${ctx.text.slice(0, 3500)}` : "",
    rules.length ? `${me}'s rules, learned from their edits:\n${rules.map((r, i) => `R${i + 1}. ${r.instruction}`).join("\n")}` : "",
    facts.length ? `What Imprint knows about ${person.displayName}:\n${facts.map((f, i) => `F${i + 1}. ${f.claim}`).join("\n")}` : "",
    promises.length ? `Open promises ${me} made to ${first(person)}:\n${promises.map((p) => `- ${p.title} (they wrote: "${p.quote}")`).join("\n")}` : "",
    `Conversation so far:\n${history}`,
    `What ${me} wants: ${instruction}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  const out = await complete(system, user, 1000);
  if (!out) return null;
  let d = parseDraft(out);
  if (!d.message) return null;
  if (!opts.keepAll && tooLong(d.message, len)) {
    const shorter = await complete(
      `${system} Your first draft was too long. Rewrite it in at most ${len!.most} words, keeping the language and the one point that matters.`,
      `${user}\n\nToo long draft:\n${d.message}`,
      600,
    );
    const s = shorter ? parseDraft(shorter) : null;
    if (s?.message && words(s.message) < words(d.message)) d = { ...s, rules: s.rules.length ? s.rules : d.rules, facts: s.facts.length ? s.facts : d.facts };
  }
  const why: WhyItem[] = [{ kind: "chat", label: `Your last ${chat.length} messages with ${first(person)} on ${where}` }];
  if (ctx)
    why.push({
      kind: "style",
      label: `How you write: ${ctx.examples} past messages${ctx.examplesToRecipient ? ` (${ctx.examplesToRecipient} to ${first(person)})` : ""}${ctx.rules.length ? `, ${ctx.rules.length} habits` : ""}`,
      detail: ctx.rules[0],
    });
  if (len) why.push({ kind: "style", label: `Length: about ${len.usual} words, like your messages to ${first(person)}` });
  const usedRules = d.rules.map((n) => rules[n - 1]).filter((r): r is Lens => !!r);
  for (const r of usedRules) why.push({ kind: "rule", label: r.title, detail: r.sourceLabel, lensId: r.id });
  const usedFacts = d.facts.map((n) => facts[n - 1]).filter(Boolean);
  for (const f of usedFacts.length ? usedFacts : facts.slice(0, 1)) why.push({ kind: "fact", label: f.claim, detail: "Imprint memory" });
  for (const p of promises.slice(0, 1)) why.push({ kind: "followup", label: p.title, detail: "Open promise" });
  return { body: d.message, why, citedLensId: usedRules[0]?.id };
}

export type RuleExtract = (before: string, after: string, person: Person) => Promise<{ title: string; rule: string } | null>;

export const extractRule: RuleExtract = async (before, after, person) => {
  const out = await complete(
    "The author edited a drafted message before sending it. Name the one reusable habit the edit shows about how the author writes, as a rule for future drafts to anyone (tone, length, wording, greeting, language, emoji, structure). Ignore changes that only fix facts specific to this one chat. Reply with JSON only: {\"title\": \"max 6 words\", \"rule\": \"one imperative sentence, max 20 words\"}, or {\"none\": true} when the edit shows no reusable habit.",
    `Recipient: ${person.displayName}\n\nDraft:\n${before}\n\nWhat the author sent:\n${after}`,
    300,
  );
  const json = out?.match(/\{[\s\S]*\}/)?.[0];
  if (!json) return null;
  try {
    const v = JSON.parse(json) as { title?: string; rule?: string; none?: boolean };
    if (v.none || !v.title?.trim() || !v.rule?.trim()) return null;
    return { title: v.title.trim().replace(/[.]$/, ""), rule: v.rule.trim() };
  } catch {
    return null;
  }
};

export function editIsMeaningful(before: string, after: string) {
  return !(similarity(before, after) > 0.97 && Math.abs(before.length - after.length) < 12) && before.trim() !== after.trim();
}

/**
 * After the owner sent a message that began as an Imprint draft: learn the habit their changes show.
 * Not from a rewrite (they cleared the draft and wrote their own: nothing of it was edited), not in sample
 * or demo inboxes, and never in the way of the send (a failed model call learns nothing).
 */
export async function learnFromSentDraft(store: Store, person: Person, draft: string, sent: string, channel: Channel, extract: RuleExtract = extractRule, record = addRule): Promise<Lens | null> {
  if (person.sample || !store.chatRoutes || notWatched(person)) return null;
  if (overlap(draft, sent) < REWRITE_BELOW) return null;
  return learnRuleFromEdit(store, person, draft.slice(0, 4000), sent, channel, extract, record).catch(() => null);
}

/** When less than this share of the shorter text's words are in the other, the owner wrote their own message: not an edit. */
export const REWRITE_BELOW = 0.3;

export async function learnRuleFromEdit(
  store: Store,
  person: Person,
  before: string,
  after: string,
  channel: Channel,
  extract: RuleExtract = extractRule,
  record: (statement: string, context: string) => Promise<boolean> = addRule,
): Promise<Lens | null> {
  // Not watched: nothing about this conversation goes to a model, not even to learn from an edit.
  if (notWatched(person)) return null;
  if (!editIsMeaningful(before, after)) return null;
  const r = await extract(before, after, person);
  if (!r) return null;
  const ruleKey = `edit_${r.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_|_$/g, "")}`;
  const t = now(store);
  store.precedents.unshift({
    id: id("prec"),
    scope: person.scope,
    source: "edit_diff",
    domain: "tone",
    ruleKey,
    situation: `Reply to ${person.displayName}`,
    originalDraft: before,
    userDecision: after,
    extractedRule: r.rule,
    createdAt: t,
  });
  const existing = store.lenses.find((l) => l.scope === person.scope && l.ruleKey === ruleKey && !l.sample);
  const lens: Lens = existing ?? {
    id: id("lens"),
    scope: person.scope,
    domain: "tone",
    ruleKey,
    title: r.title,
    instruction: r.rule,
    sourceLabel: `per your edit for ${first(person)}`,
    confidence: 0.7,
    shareableWithTeam: false,
    active: true,
    updatedAt: t,
  };
  if (existing) {
    existing.confidence = Math.min(0.97, existing.confidence + 0.1);
    existing.instruction = r.rule;
    existing.active = true;
    existing.updatedAt = t;
  } else store.lenses.unshift(lens);
  lens.origin = { person: person.displayName, channel, before: before.slice(0, 600), after: after.slice(0, 600), at: t };
  log(store, "lens", `Learned from your edit: ${r.rule}`);
  if (!person.sample) {
    const to = person.scope === "work" ? person.displayName : "a personal contact";
    lens.origin.savedToImprint = await record(r.rule, `Learned in Imprint Inbox from an edit of a ${CHANNEL_NAME[channel] ?? channel} reply to ${to}.`).catch(() => false);
  }
  return lens;
}

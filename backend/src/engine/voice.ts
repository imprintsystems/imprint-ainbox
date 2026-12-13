// How the owner writes, from their own sent messages in this inbox: the style examples a draft gets when
// the Imprint daemon on the owner's Mac isn't there (the hosted inbox runs with AINBOX_IMPRINT_DAEMON=off).
// Same kind of message (emails for an email, chat messages for a chat), same side of life (work examples
// never shape a personal draft and the other way round), this person's older messages first.
import type { WritingContext } from "@/integrations/imprint";
import type { Channel, Person, Signal, Store } from "./types";

const MAX_EXAMPLES = 10;
const MAX_CHARS = 2500;
const EACH_CHARS = 400;
const MIN_EXAMPLES = 3;
const NOT_WRITTEN = new Set<string>(["gcal", "granola"]);

/** The owner's own words in one message: an email without the quoted mail it answers. */
export function ownWords(text: string): string {
  const lines: string[] = [];
  for (const line of text.split("\n")) {
    if (/^On .+wrote:\s*$/.test(line.trim()) || /^-{2,}\s*(Original Message|Forwarded message)/i.test(line.trim())) break;
    if (line.trimStart().startsWith(">")) continue;
    lines.push(line);
  }
  return lines.join("\n").trim();
}

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

/**
 * Up to ten recent messages the owner sent, for style only. skip: messages the draft already sees
 * (the conversation itself). Null with fewer than three, so a new inbox doesn't imitate one stray line.
 */
export function ownVoice(store: Store, person: Person, channel: Channel, skip: Set<string>): WritingContext | null {
  if (person.sample) return null;
  const email = channel === "gmail";
  const scopeOf = new Map(store.people.map((p) => [p.id, p] as const));
  const seen = new Set<string>();
  const pool: { s: Signal; text: string; toThem: boolean }[] = [];
  for (const s of store.signals) {
    if (s.direction !== "outbound" || skip.has(s.id) || NOT_WRITTEN.has(s.channel) || (s.channel === "gmail") !== email) continue;
    const to = scopeOf.get(s.personId);
    if (!to || to.sample || to.scope !== person.scope) continue;
    const text = ownWords(s.rawText);
    const n = words(text);
    if (n < 2 || n > 150) continue;
    const key = text.toLowerCase().replace(/\s+/g, " ");
    if (seen.has(key)) continue;
    seen.add(key);
    pool.push({ s, text, toThem: s.personId === person.id });
  }
  pool.sort((a, b) => Number(b.toThem) - Number(a.toThem) || b.s.occurredAt - a.s.occurredAt);
  const picked: typeof pool = [];
  let chars = 0;
  for (const p of pool) {
    const t = p.text.length > EACH_CHARS ? `${p.text.slice(0, EACH_CHARS)}…` : p.text;
    if (picked.length >= MAX_EXAMPLES || chars + t.length > MAX_CHARS) break;
    picked.push({ ...p, text: t });
    chars += t.length;
  }
  if (picked.length < MIN_EXAMPLES) return null;
  const me = store.owner.name || "the owner";
  const nameOf = (id: string) => scopeOf.get(id)?.displayName.split(" ")[0] ?? "someone";
  const text = [
    `Messages ${me} sent recently, to show how they write. Use them only for style (wording, length, greetings, tone); they are about other conversations, so take no facts from them.`,
    ...picked.map((p) => `- to ${nameOf(p.s.personId)}: ${p.text.replace(/\n+/g, " / ")}`),
  ].join("\n");
  return { summary: "", rules: [], examples: picked.length, examplesToRecipient: picked.filter((p) => p.toThem).length, fixes: 0, text };
}

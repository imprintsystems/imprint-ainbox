// The reply box's button (Option key): three things the owner asks for in one conversation.
// - draft: a reply in the owner's voice, returned to the page to edit. Nothing is stored or sent;
//   sending stays the owner's own click (people/:id/send, through the guards). With a rough note
//   from the reply box ("ja passt, donnerstag geht"), the draft is that note written out the way the
//   owner writes to this person: every point kept, nothing added.
// - catchup: a short summary of the unread messages, or of the recent conversation.
// - loose_ends: what each side still owes (open asks and promises).
// Only on demand: nothing here runs in the background. Catch-up and loose ends fall back to the plain
// patterns when no model is set up, so they always answer; a draft needs a model.
import { log } from "@/db/store";
import { complete, drafter } from "@/integrations/claude";
import { ASK } from "./asks";
import { draftWithContext } from "./drafting";
import { followupInstruction, handoffChannel, type OwnChannel } from "./executor";
import { detectPromise, openFollowups } from "./followups";
import { REPLY_INSTRUCTION } from "./instructions";
import { useQuota } from "./judgments";
import type { Person, Signal, Store, WhyItem } from "./types";
import { notWatched } from "./watch";

export type AssistAction = "draft" | "catchup" | "loose_ends";
export const ASSIST_ACTIONS: AssistAction[] = ["draft", "catchup", "loose_ends"];

/** Model calls a day for the three actions together (shared with on-demand drafts). */
export const ASSISTS_PER_DAY = 200;
const CHAT_MAX = 40;
const TEXT_MAX = 1200;
const POINTS_MAX = 5;
/** The longest rough note the reply box passes on as the owner's intent. */
export const INTENT_MAX = 2000;

export type AssistResult =
  | { action: "draft"; channel: OwnChannel; text: string; why: WhyItem[]; fromIntent: boolean }
  | { action: "catchup"; scope: "unread" | "recent"; count: number; points: string[]; by: "model" | "rules" }
  | { action: "loose_ends"; you: string[]; them: string[]; by: "model" | "rules" };

const OWN: OwnChannel[] = ["gmail", "whatsapp", "linkedin", "slack"];
const firstName = (p: Person) => p.displayName.split(" ")[0];
const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);
const oneLine = (t: string) => t.replace(/\s+/g, " ").trim();

function chatOf(store: Store, person: Person): Signal[] {
  return store.signals.filter((s) => s.personId === person.id && s.channel !== "granola" && s.channel !== "gcal").sort((a, b) => a.occurredAt - b.occurredAt);
}

function transcript(store: Store, person: Person, chat: Signal[]): string {
  const me = store.owner.name || "Me";
  return chat
    .slice(-CHAT_MAX)
    .map((s) => `[${new Date(s.occurredAt).toISOString().slice(0, 16).replace("T", " ")}] ${s.direction === "outbound" ? me : (s.author ?? person.displayName)}: ${s.subject ? `(${s.subject}) ` : ""}${clip(s.rawText, TEXT_MAX)}`)
    .join("\n");
}

/** A JSON object out of a model answer, or null. */
function json(out: string | null): Record<string, unknown> | null {
  const m = out?.match(/\{[\s\S]*\}/)?.[0];
  if (!m) return null;
  try {
    return JSON.parse(m) as Record<string, unknown>;
  } catch {
    return null;
  }
}

const strings = (x: unknown, max = POINTS_MAX) => (Array.isArray(x) ? x.filter((v): v is string => typeof v === "string" && !!v.trim()).map((v) => oneLine(v)).slice(0, max) : []);

function quota(store: Store): boolean {
  return useQuota(store, "drafts", ASSISTS_PER_DAY);
}

/** What the model is told when the owner typed a rough note: their points, in their words, written out. */
export function intentInstruction(me: string, intent: string): string {
  return [
    `${me} typed a rough note of what they want to say. Turn it into the message ${me} would send, in full sentences:`,
    "keep every point, answer, date, number and commitment in the note, in its order; add nothing the note doesn't say (no new offers, questions, reasons or details);",
    "use the note's language. Use the conversation only to understand what the note refers to.",
    `Rough note: """${intent}"""`,
  ].join(" ");
}

/** rules: false writes the draft without the owner's learned writing rules (to compare, in the demo). */
export async function assist(store: Store, person: Person, action: AssistAction, opts: { channel?: string; intent?: string; rules?: boolean } = {}): Promise<AssistResult> {
  const chat = chatOf(store, person);
  if (!chat.length) throw new Error(`No messages with ${firstName(person)} yet`);
  if (action === "draft") return draft(store, person, opts.channel, typeof opts.intent === "string" ? opts.intent.trim().slice(0, INTENT_MAX) : "", opts.rules !== false);
  // Not watched: the summaries come from patterns on this machine, never from a model.
  if (notWatched(person) && action === "catchup") {
    const scope = catchUpScope(person, chat);
    return { action: "catchup", scope: scope.scope, count: scope.messages.length, points: catchUpByRules(store, person, scope.scope, scope.messages), by: "rules" };
  }
  if (notWatched(person)) return { action: "loose_ends", ...looseEndsByRules(store, person, chat), by: "rules" };
  if (action === "catchup") return catchUp(store, person, chat);
  return looseEnds(store, person, chat);
}

async function draft(store: Store, person: Person, channel?: string, intent = "", rules = true): Promise<AssistResult> {
  if (drafter() === "off") throw new Error("Drafting isn't set up for this inbox yet");
  if (!quota(store)) throw new Error("That's today's limit for drafts. It resets at midnight UTC.");
  const ch: OwnChannel = OWN.includes(channel as OwnChannel) ? (channel as OwnChannel) : handoffChannel(store, person);
  const loop = store.loops.find((l) => l.personId === person.id && l.state === "ready");
  const instruction = intent ? intentInstruction(store.owner.name || "the owner", intent) : loop ? followupInstruction(store, loop) : REPLY_INSTRUCTION;
  const d = await draftWithContext(store, person, instruction, ch, { keepAll: !!intent, rules });
  if (!d) throw new Error("Couldn't write a draft right now. Try again in a moment.");
  log(store, "execute", `${intent ? "Wrote out a note" : "Drafted a reply"} to ${person.displayName} on request`);
  return { action: "draft", channel: ch, text: d.body, why: d.why, fromIntent: !!intent };
}

/** Their messages since the owner last read the chat, else the last few days of the conversation. */
function catchUpScope(person: Person, chat: Signal[]) {
  const unread = chat.filter((s) => s.direction === "inbound" && s.occurredAt > (person.readAt ?? 0));
  if (unread.length) return { scope: "unread" as const, messages: unread };
  const lastAt = chat[chat.length - 1].occurredAt;
  return { scope: "recent" as const, messages: chat.filter((s) => s.occurredAt >= lastAt - 7 * 86_400_000).slice(-20) };
}

async function catchUp(store: Store, person: Person, chat: Signal[]): Promise<AssistResult> {
  const { scope, messages } = catchUpScope(person, chat);
  const me = store.owner.name || "the owner";
  if (drafter() !== "off" && quota(store)) {
    const system = [
      `Catch ${me} up on their conversation with ${person.displayName}${scope === "unread" ? `: only the ${messages.length} unread messages marked NEW matter, the rest is context` : ""}.`,
      `Give at most ${POINTS_MAX} short points, most important first: what happened, what was decided, what ${firstName(person)} wants. Each point one plain sentence.`,
      "Write in the language of the conversation. Facts from the messages only, no advice, no greeting.",
      'Reply with JSON only: {"points": ["...", "..."]}.',
    ].join(" ");
    const ids = new Set(messages.map((s) => s.id));
    const lines = chat.slice(-CHAT_MAX).map((s) => `${ids.has(s.id) && scope === "unread" ? "NEW " : ""}${transcript(store, person, [s])}`);
    const points = strings(json(await complete(system, lines.join("\n"), 500))?.points);
    if (points.length) return { action: "catchup", scope, count: messages.length, points, by: "model" };
  }
  return { action: "catchup", scope, count: messages.length, points: catchUpByRules(store, person, scope, messages), by: "rules" };
}

/** Without a model: who wrote how much, what they asked, and their latest words. */
export function catchUpByRules(store: Store, person: Person, scope: "unread" | "recent", messages: Signal[]): string[] {
  const them = messages.filter((s) => s.direction === "inbound");
  const name = firstName(person);
  const points: string[] = [];
  const authors = [...new Set(them.map((s) => (s.author ?? person.displayName).split(" ")[0]))];
  if (scope === "unread") points.push(`${them.length} new ${them.length === 1 ? "message" : "messages"} from ${person.group ? authors.join(", ") : name}.`);
  else {
    const mine = messages.length - them.length;
    points.push(`Recently: ${them.length} from ${person.group ? "the group" : name}, ${mine} from you.`);
  }
  const subjects = [...new Set(messages.map((s) => s.subject).filter((s): s is string => !!s))];
  if (subjects.length) points.push(`About: ${subjects.slice(0, 2).map((s) => `“${clip(s, 80)}”`).join(", ")}.`);
  const asked = them.flatMap((s) => sentences(s.rawText).filter((x) => ASK.test(x))).slice(-2);
  for (const q of asked) points.push(`Asks: “${clip(q, 140)}”`);
  const last = them[them.length - 1];
  if (last && !asked.some((q) => last.rawText.includes(q))) points.push(`Latest: “${clip(oneLine(last.rawText), 160)}”`);
  return points.slice(0, POINTS_MAX);
}

function sentences(text: string): string[] {
  return oneLine(text)
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

async function looseEnds(store: Store, person: Person, chat: Signal[]): Promise<AssistResult> {
  const rules = looseEndsByRules(store, person, chat);
  if (drafter() === "off" || !quota(store)) return { action: "loose_ends", ...rules, by: "rules" };
  const me = store.owner.name || "the owner";
  const system = [
    `List the loose ends between ${me} and ${person.displayName}: things one side asked for or promised that no later message settles.`,
    `"you": what ${me} still owes (answers, promised sends, decisions). "them": what ${firstName(person)} still owes ${me}.`,
    "Each item one short plain sentence starting with a verb, in the language of the conversation. Leave out anything already done. Empty lists are fine.",
    'Reply with JSON only: {"you": ["..."], "them": ["..."]}.',
  ].join(" ");
  const known = openFollowups(store, person.id).map((f) => `- ${f.kind === "promise" ? me : person.displayName} ${f.kind === "promise" ? "promised" : "was asked"}: ${f.title}`);
  const user = [known.length ? `Already tracked:\n${known.join("\n")}` : "", `Conversation:\n${transcript(store, person, chat)}`].filter(Boolean).join("\n\n");
  const out = json(await complete(system, user, 600));
  if (!out) return { action: "loose_ends", ...rules, by: "rules" };
  return { action: "loose_ends", you: strings(out.you), them: strings(out.them), by: "model" };
}

/**
 * Without a model: open promises and asks Imprint tracks, a promise in the owner's latest message
 * (nothing they wrote since can have delivered it), and a question still unanswered on either side.
 */
export function looseEndsByRules(store: Store, person: Person, chat: Signal[]): { you: string[]; them: string[] } {
  const you: string[] = [];
  const them: string[] = [];
  const tracked = openFollowups(store, person.id);
  for (const f of tracked) (f.kind === "promise" ? you : them).push(f.title);
  const mine = [...chat].reverse().find((s) => s.direction === "outbound");
  const promised = mine && !tracked.some((f) => f.signalId === mine.id) ? detectPromise(mine.rawText) : null;
  if (promised) you.push(`You said “${clip(promised, 140)}”`);
  const last = chat[chat.length - 1];
  const tail: Signal[] = [];
  for (let i = chat.length - 1; i >= 0 && chat[i].direction === last.direction; i--) tail.unshift(chat[i]);
  const asked = tail.flatMap((s) => sentences(s.rawText).filter((x) => ASK.test(x)));
  if (asked.length) {
    const q = clip(asked[asked.length - 1], 140);
    if (last.direction === "inbound") you.push(`Answer “${q}”`);
    else them.push(`Answer your question “${q}”`);
  }
  return { you: [...new Set(you)].slice(0, POINTS_MAX), them: [...new Set(them)].slice(0, POINTS_MAX) };
}

export function isAssistAction(x: unknown): x is AssistAction {
  return ASSIST_ACTIONS.includes(x as AssistAction);
}

import { readAsk } from "./asks";
import { freshJudgment, type Judgment } from "./judgments";
import { linkedPeople, shareImportance } from "./links";
import type { Loop, Person, Signal, Store } from "./types";

export type SignalKey = "relationship" | "crm" | "close" | "you_start" | "promise" | "ask" | "low_signal" | "nothing_asked" | "stale" | "never_replied" | "kind" | "bulk";

export interface Hit {
  key: SignalKey;
  weight: number;
  label: string;
}

export interface Importance {
  important: boolean;
  reason: string;
  by: "you" | "imprint";
  hits: Hit[];
}

const BASE: Record<SignalKey, number> = {
  relationship: 3,
  crm: 3,
  close: 1,
  you_start: 1,
  promise: 2,
  ask: 2,
  low_signal: -2,
  nothing_asked: 0,
  stale: -1,
  never_replied: -2,
  kind: 2,
  bulk: -6,
};

export const THRESHOLD = 3;
const STEP = 0.5;
const D = 86_400_000;

const ROLES: [RegExp, string][] = [
  [/co-?founder|mitgründer/i, "Cofounder"],
  [/colleague|kollege|kollegin|team|works? (at|in|for|with|on)|arbeitet|head of|\b(CEO|CTO|COO|CFO|manager|lead)\b/i, "Colleague"],
  [/\b(client|customer|kunde|kundin)\b/i, "Client"],
  [/\b(investor|investiert|business angel|VC)\b/i, "Investor"],
  [/\b(deal|offer|angebot|proposal|contract|vertrag|project|projekt|capstone|startup|company|firma|meeting)\b/i, "Work contact"],
];

export function relationshipFrom(facts: string[]): string | null {
  for (const [re, label] of ROLES) if (facts.some((f) => re.test(f))) return label;
  return null;
}

const KIND: Record<string, [number, string]> = {
  pitch: [0, "cold pitch"],
  warm_pitch: [2, "pitch through an intro"],
  intro_request: [2, "asks for an intro"],
  portfolio_update: [2, "portfolio founder"],
  co_investor: [2, "co-investor"],
  lp: [2, "LP"],
  investor: [2, "investor"],
  customer: [2, "customer"],
  prospect_reply: [2, "prospect replied"],
  partner: [1, "partner"],
  colleague: [1, "colleague"],
  candidate: [1, "candidate"],
};

export function askFromJudgment(j: Judgment, texts: string[]): Hit | null {
  if (j.asks === "yes") return j.urgency === "today" ? { key: "ask", weight: 3, label: "needs an answer today" } : { key: "ask", weight: BASE.ask, label: "asks you something" };
  if (j.asks === "unsure" || j.by === "patterns") return readAsk(texts);
  if (j.smallTalk === "yes") return { key: "low_signal", weight: BASE.low_signal, label: "small talk" };
  return { key: "nothing_asked", weight: BASE.nothing_asked, label: "nothing asked" };
}

export { readAsk } from "./asks";

function chatSignals(store: Store, person: Person): Signal[] {
  return store.signals
    .filter((s) => s.personId === person.id && s.channel !== "granola" && s.channel !== "gcal")
    .sort((a, b) => a.occurredAt - b.occurredAt);
}

export function behaviour(chat: Signal[]) {
  const replies: number[] = [];
  let waitingSince: number | null = null;
  let starts = 0;
  let prev: Signal | null = null;
  for (const s of chat) {
    const newThread = !prev || s.occurredAt - prev.occurredAt > 8 * 3_600_000;
    if (newThread && s.direction === "outbound") starts++;
    if (s.direction === "inbound" && waitingSince === null) waitingSince = s.occurredAt;
    if (s.direction === "outbound" && waitingSince !== null) {
      replies.push(s.occurredAt - waitingSince);
      waitingSince = null;
    }
    prev = s;
  }
  replies.sort((a, b) => a - b);
  const median = replies.length ? replies[Math.floor(replies.length / 2)] : null;
  return { sent: chat.filter((s) => s.direction === "outbound").length, replies: replies.length, medianReplyMs: median, starts };
}

export function weightOf(store: Store, key: SignalKey, base: number): number {
  const learned = store.importanceLearned?.[key] ?? 0;
  const w = base + learned;
  return base >= 0 ? Math.max(0, w) : Math.min(0, w);
}

export function promiseOvertaken(store: Store, loop: Loop): boolean {
  if (loop.triggerType !== "followup_due") return false;
  const f = store.followups?.find((x) => x.surfacedLoopId === loop.id);
  if (!f || f.kind !== "promise") return false;
  return store.signals.some((s) => s.personId === loop.personId && s.direction === "outbound" && s.occurredAt > f.saidAt && s.channel !== "gcal" && s.channel !== "granola");
}

/**
 * A group needs the owner only when it is about them: they are mentioned, someone replies to their
 * message, or the first message after theirs asks a question. Everything else in groups waits.
 */
function groupImportance(store: Store, person: Person): Importance {
  const chat = chatSignals(store, person);
  const lastOut = chat.reduce((m, s) => (s.direction === "outbound" ? Math.max(m, s.occurredAt) : m), 0);
  const tail = chat.filter((s) => s.direction === "inbound" && s.occurredAt > lastOut);
  const hits: Hit[] = [];
  const mention = tail.find((s) => s.toYou);
  if (mention) hits.push({ key: "ask", weight: BASE.ask + 1, label: `${mention.author ?? "someone"} wrote to you` });
  else if (lastOut && tail[0] && tail[0].rawText.includes("?")) hits.push({ key: "ask", weight: BASE.ask + 1, label: `${tail[0].author ?? "someone"} asks after your message` });
  const important = hits.length > 0;
  return { important, reason: important ? cap(hits[0].label) : tail.length ? "Group, nothing for you" : "Group", by: "imprint", hits };
}

export function autoImportance(store: Store, person: Person, loop?: Loop | null, t = Date.now()): Importance {
  if (person.group) return groupImportance(store, person);
  const hits: Hit[] = [];
  const add = (key: SignalKey, base: number, label: string) => hits.push({ key, weight: weightOf(store, key, base), label });
  const role = relationshipFrom(person.memory?.facts ?? []);
  const j = freshJudgment(store, person);
  const kind = j?.kind ? KIND[j.kind] : undefined;
  if (role) add("relationship", BASE.relationship, role);
  else if (person.crmRecordId) add("crm", BASE.crm, person.company ? `${person.company} in Attio` : "In Attio");
  else if (kind) add("kind", kind[0], kind[1]);
  if (j?.bulk === "yes") add("bulk", BASE.bulk, "sent to many people");
  const chat = chatSignals(store, person);
  const b = behaviour(chat);
  if (b.sent >= 5 && b.medianReplyMs !== null && b.medianReplyMs < 3 * 3_600_000) add("close", BASE.close, "you reply fast");
  if (b.starts >= 2) add("you_start", BASE.you_start, "you often write first");
  const lastOut = chat.reduce((m, s) => (s.direction === "outbound" ? Math.max(m, s.occurredAt) : m), 0);
  if (loop?.triggerType === "followup_due") {
    const f = store.followups?.find((x) => x.surfacedLoopId === loop.id);
    if (f?.kind === "waiting") add("promise", BASE.promise, "your question is unanswered");
    else if (f && promiseOvertaken(store, loop)) hits.push({ key: "promise", weight: 0, label: "you wrote since your promise" });
    else add("promise", BASE.promise, "your promise is due");
  }
  const tail = chat.filter((s) => s.direction === "inbound" && s.occurredAt > lastOut);
  const texts = tail.map((s) => s.rawText);
  const ask = loop?.triggerType === "followup_due" ? null : j ? askFromJudgment(j, texts) : readAsk(texts);
  if (ask) add(ask.key, ask.weight, ask.label);
  else if (!tail.length && lastOut) hits.push({ key: "nothing_asked", weight: 0, label: "you wrote last" });
  const lastIn = tail[tail.length - 1]?.occurredAt;
  if (lastIn && t - lastIn > 4 * D) add("stale", BASE.stale, `${Math.floor((t - lastIn) / D)} days old`);
  if (!person.sample && !role && !(kind && kind[0] > 0) && b.sent === 0) add("never_replied", BASE.never_replied, "you've never replied");
  const score = hits.reduce((s, h) => s + h.weight, 0);
  const important = score >= THRESHOLD && !(loop && promiseOvertaken(store, loop));
  return { important, reason: reasonFor(important, hits), by: "imprint", hits };
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function reasonFor(important: boolean, hits: Hit[]): string {
  const pos = hits.filter((h) => h.weight > 0).sort((a, b) => b.weight - a.weight);
  if (important) {
    const rel = pos.find((h) => h.key === "relationship" || h.key === "crm" || h.key === "kind");
    const ask = pos.find((h) => h.key === "ask" || h.key === "promise");
    const picks = [rel, ask].filter((h): h is Hit => !!h);
    for (const h of pos) if (picks.length < 2 && !picks.includes(h)) picks.push(h);
    return cap(picks.map((h) => h.label).join(", "));
  }
  const find = (...keys: SignalKey[]) => hits.find((h) => keys.includes(h.key));
  const bulk = find("bulk");
  if (bulk) return cap(bulk.label);
  const never = find("never_replied");
  if (never) return cap([find("kind")?.label, never.label].filter(Boolean).join(", "));
  const rel = find("relationship", "crm", "kind");
  const what = find("ask", "promise", "low_signal", "nothing_asked");
  const parts = [rel, what, find("stale")].filter((h): h is Hit => !!h).map((h) => h.label);
  if (!rel && what && what.weight > 0 && parts.length < 2) parts.push("no close tie");
  return cap(parts.slice(0, 2).join(", ") || "nothing asked");
}

export function importanceOf(store: Store, person: Person, loop?: Loop | null, t = Date.now()): Importance {
  const auto = autoImportance(store, person, loop, t);
  if (!person.importance) return auto;
  const important = person.importance === "important";
  return { ...auto, important, by: "you", reason: important ? "You marked important" : "You moved this to Other" };
}

export function setImportance(store: Store, person: Person, to: "important" | "other", loop?: Loop | null, t = Date.now()): string | null {
  const auto = autoImportance(store, person, loop, t);
  person.importance = to;
  shareImportance(store, person);
  const wantImportant = to === "important";
  if (auto.important === wantImportant) return null;
  const learned = (store.importanceLearned ??= {});
  const touched: Hit[] = [];
  for (const h of auto.hits) {
    if (wantImportant ? h.weight === 0 && BASE[h.key] === 0 : h.weight <= 0) continue;
    const next = Math.max(-2, Math.min(2, (learned[h.key] ?? 0) + (wantImportant ? STEP : -STEP)));
    if (next === (learned[h.key] ?? 0)) continue;
    learned[h.key] = next;
    touched.push(h);
  }
  if (!touched.length) return null;
  const what = touched.map((h) => `“${h.label}”`).slice(0, 2).join(" and ");
  return wantImportant ? `Imprint will count ${what} for more` : `Imprint will count ${what} for less`;
}

const MEMORY_TTL_MS = 6 * 3_600_000;

export async function refreshMemory(store: Store, person: Person, look: (name: string) => Promise<{ claim: string }[]>, connected: () => boolean | null, t = Date.now()) {
  if (person.sample || (person.memory && t - person.memory.at < MEMORY_TTL_MS)) return;
  // Linked people share their facts: a fresh lookup for one of them serves all.
  const fresh = linkedPeople(store, person).find((p) => p.memory && t - p.memory.at < MEMORY_TTL_MS)?.memory;
  if (fresh) person.memory = { facts: [...fresh.facts], at: fresh.at };
  else {
    const facts = await look(person.displayName).catch(() => []);
    if (!facts.length && !connected()) return;
    person.memory = { facts: facts.map((f) => f.claim), at: t };
    for (const other of linkedPeople(store, person)) other.memory = { facts: [...person.memory.facts], at: t };
  }
  if (person.scope === "personal" && person.scopeBy !== "you" && relationshipFrom(person.memory.facts)) {
    person.scope = "work";
    person.scopeBy = "memory";
  }
}

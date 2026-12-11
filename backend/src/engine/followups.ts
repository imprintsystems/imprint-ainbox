import { activeLoopFor } from "@/db/guards";
import { id, log, now } from "@/db/store";
import { complete } from "@/integrations/claude";
import type { Followup, Loop, Person, Signal, Store } from "./types";

const D = 86_400_000;
const SCAN_DAYS = 14;
const WAIT_DAYS = 3;

const DAY_NAMES: [RegExp, number][] = [
  [/\b(monday|montag|mänti?g|montig)\b/i, 1],
  [/\b(tuesday|dienstag|ziischtig|zischtig)\b/i, 2],
  [/\b(wednesday|mittwoch|mittwuch)\b/i, 3],
  [/\b(thursday|donnerstag|dunnstig|donschtig)\b/i, 4],
  [/\b(friday|freitag|friitig|fritig)\b/i, 5],
  [/\b(saturday|samstag|samschtig)\b/i, 6],
  [/\b(sunday|sonntag|sunntig)\b/i, 0],
];

const PROMISE = [
  /\b(i'?ll|i will|i'?m going to|let me)\s+(send|share|get back|follow up|check|look|forward|intro|introduce|call|write|ping|text|draft|prepare)\b[^.!?\n]*/i,
  /\b(ich|i)\s+(schick|schicke|send|sende|meld|melde|mäld|lueg|luege|schau|schaue|ruef|rufe|schrib|schreibe|mach|mache)\s?(dir|dich|euch|ihne|ihnen|mich|mi|di)?\b[^.!?\n]*/i,
  /\bwenn ich dir\b[^.!?\n]*\b(schick|send)[^.!?\n]*/i,
];

export function dueFrom(saidAt: number, text: string): number {
  const said = new Date(saidAt);
  const at9 = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 9).getTime();
  const t = text.toLowerCase();
  if (/\b(tomorrow|morgen|morn)\b/.test(t)) return at9(new Date(saidAt + D));
  if (/\b(today|tonight|heute|hüt|hütt|later|später|spöter)\b/.test(t)) return saidAt + 6 * 3_600_000;
  for (const [re, day] of DAY_NAMES)
    if (re.test(t)) {
      const ahead = (day - said.getDay() + 7) % 7 || 7;
      return at9(new Date(saidAt + ahead * D));
    }
  if (/\b(next week|nächste woche|nächscht wuche|nöchst wuche)\b/.test(t)) return at9(new Date(saidAt + 7 * D));
  if (/\b(this week|diese woche|die wuche|da wuche|da wuchee|di wuche)\b/.test(t)) {
    const ahead = (5 - said.getDay() + 7) % 7;
    return at9(new Date(saidAt + ahead * D)) + 8 * 3_600_000;
  }
  return at9(new Date(saidAt + 2 * D));
}

export function detectPromise(text: string): string | null {
  for (const re of PROMISE) {
    const m = text.match(re);
    if (m) return m[0].trim().replace(/[,;:]$/, "");
  }
  return null;
}

const first = (p: Person) => p.displayName.split(" ")[0];

function chatOf(store: Store, person: Person): Signal[] {
  return store.signals
    .filter((s) => s.personId === person.id && (s.channel === "whatsapp" || s.channel === "linkedin" || s.channel === "slack" || s.channel === "gmail"))
    .sort((a, b) => a.occurredAt - b.occurredAt);
}

function addFollowup(store: Store, f: Omit<Followup, "id">): Followup | null {
  store.followups ??= [];
  if (store.followups.some((x) => x.signalId === f.signalId && x.kind === f.kind)) return null;
  const made = { id: id("fu"), ...f };
  store.followups.push(made);
  log(store, "timer", `Follow-up for ${store.people.find((p) => p.id === f.personId)?.displayName}: ${f.title}`);
  return made;
}

const MOMENT = /meet\.google\.com|zoom\.us|teams\.microsoft|\b(chunsch no|chunnsch no|bisch da|wo bisch|bist du da|wo bist du|kommst du noch|are you coming|where are you|you there|im call|in the call)\b/i;

function expired(f: Followup) {
  return f.kind === "waiting" && MOMENT.test(f.quote);
}

function waitingOn(store: Store, person: Person, chat: Signal[]) {
  const last = chat[chat.length - 1];
  if (!last || last.direction !== "outbound" || !last.rawText.includes("?") || MOMENT.test(last.rawText)) return;
  if (now(store) - last.occurredAt < WAIT_DAYS * D) return;
  addFollowup(store, {
    personId: person.id,
    kind: "waiting",
    title: `${first(person)} hasn't answered your question`,
    quote: last.rawText.slice(0, 200),
    signalId: last.id,
    saidAt: last.occurredAt,
    dueAt: last.occurredAt + WAIT_DAYS * D,
  });
}

export function scanChatByRules(store: Store, person: Person) {
  const chat = chatOf(store, person);
  const since = now(store) - SCAN_DAYS * D;
  for (const s of chat) {
    if (s.direction !== "outbound" || s.occurredAt < since) continue;
    const said = detectPromise(s.rawText);
    if (!said) continue;
    addFollowup(store, { personId: person.id, kind: "promise", title: `You said: “${said}”`, quote: s.rawText.slice(0, 240), signalId: s.id, saidAt: s.occurredAt, dueAt: dueFrom(s.occurredAt, s.rawText) });
  }
  waitingOn(store, person, chat);
}

const VAGUE = /\b(follow(ing)?[ -]up|as promised|get back to|circle back|check in)\b/i;

export function tidyTitle(title: string, quote: string): string {
  const t = title.trim().replace(/[.]$/, "");
  if (t && !VAGUE.test(t) && t.length <= 60) return t;
  let said = "";
  for (const part of quote.trim().split(/(?<=[.!?])\s/)) {
    said = said ? `${said} ${part}` : part;
    if (said.length >= 15) break;
  }
  return `You said: “${said.length > 50 ? `${said.slice(0, 50).replace(/\s+\S*$/, "")}…` : said}”`;
}

export type Extracted = { quote: string; title: string; due_in_days?: number };

export async function extractPromises(person: Person, lines: string[]): Promise<Extracted[] | null> {
  const out = await complete(
    "You read a chat and list promises the owner (lines marked Owner) made that are still open: things they said he would send, do, check or come back with. Skip greetings, plans already done later in the chat, and vague pleasantries. Messages may be in English, German or Swiss German. Reply with JSON only: {\"promises\":[{\"quote\":\"exact words the owner wrote, copied verbatim\",\"title\":\"the concrete thing the owner promised, as a short English to-do starting with a verb, max 7 words, e.g. Send Dennis the new version, Tell Juan how the pivot goes. Never write Follow up or as promised\",\"due_in_days\":number of days after the message it was due}]}. Empty list when there are none.",
    `Chat with ${person.displayName}, oldest first:\n${lines.join("\n")}`,
    800,
  );
  if (!out) return null;
  const json = out.match(/\{[\s\S]*\}/)?.[0];
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as { promises?: Extracted[] };
    return (parsed.promises ?? []).filter((p) => typeof p.quote === "string" && typeof p.title === "string");
  } catch {
    return null;
  }
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

export async function scanChat(store: Store, person: Person, extract: typeof extractPromises = extractPromises) {
  const chat = chatOf(store, person);
  const last = chat[chat.length - 1];
  if (!last || person.sample) return;
  store.scannedChats ??= {};
  if (store.scannedChats[person.id] === last.externalId) return;
  const since = now(store) - SCAN_DAYS * D;
  const recent = chat.filter((s) => s.occurredAt >= since).slice(-30);
  if (!recent.some((s) => s.direction === "outbound")) {
    store.scannedChats[person.id] = last.externalId;
    return;
  }
  const fmt = (s: Signal) => `[${new Date(s.occurredAt).toISOString().slice(0, 16).replace("T", " ")}] ${s.direction === "outbound" ? "Owner" : first(person)}: ${s.rawText.replace(/\n+/g, " ").slice(0, 400)}`;
  const found = await extract(person, recent.map(fmt));
  if (found === null) scanChatByRules(store, person);
  else
    for (const p of found) {
      const q = norm(p.quote).slice(0, 60);
      const sig = [...recent].reverse().find((s) => s.direction === "outbound" && norm(s.rawText).includes(q));
      if (!sig || !q) continue;
      const due = typeof p.due_in_days === "number" && p.due_in_days >= 0 ? sig.occurredAt + Math.max(p.due_in_days, 0.25) * D : dueFrom(sig.occurredAt, sig.rawText);
      addFollowup(store, { personId: person.id, kind: "promise", title: tidyTitle(p.title, sig.rawText), quote: sig.rawText.slice(0, 240), signalId: sig.id, saidAt: sig.occurredAt, dueAt: due });
    }
  waitingOn(store, person, chat);
  store.scannedChats[person.id] = last.externalId;
}

export function openFollowups(store: Store, personId?: string): Followup[] {
  return (store.followups ?? []).filter((f) => !f.doneAt && !expired(f) && (!personId || f.personId === personId)).sort((a, b) => a.dueAt - b.dueAt);
}

export function surfaceDue(store: Store): Loop[] {
  const t = now(store);
  const made: Loop[] = [];
  for (const f of store.followups ?? []) {
    const loop = f.surfacedLoopId && expired(f) ? store.loops.find((l) => l.id === f.surfacedLoopId && l.state === "ready") : undefined;
    if (loop) loop.state = "dismissed";
  }
  for (const f of openFollowups(store)) {
    if (f.dueAt > t || f.surfacedLoopId) continue;
    const person = store.people.find((p) => p.id === f.personId);
    if (!person || person.archivedAt || (person.snoozedUntil && person.snoozedUntil > t)) continue;
    if (activeLoopFor(store, person.id)) continue;
    const loop: Loop = {
      id: id("loop"),
      personId: person.id,
      state: "ready",
      triggerType: "followup_due",
      summary: f.title,
      decayLabel: "Due",
      priorityScore: 0.65,
      createdAt: t,
      updatedAt: t,
    };
    store.loops.push(loop);
    f.surfacedLoopId = loop.id;
    made.push(loop);
    log(store, "timer", `Follow-up due: ${f.title}`);
  }
  return made;
}

export function closeFollowup(store: Store, followupId: string) {
  const f = store.followups?.find((x) => x.id === followupId);
  if (!f) throw new Error("Follow-up not found");
  f.doneAt = now(store);
  const loop = f.surfacedLoopId ? store.loops.find((l) => l.id === f.surfacedLoopId) : undefined;
  if (loop && (loop.state === "ready" || loop.state === "prepping")) loop.state = "dismissed";
}

export function closeFollowupsForLoop(store: Store, loop: Loop) {
  for (const f of store.followups ?? []) if (!f.doneAt && (f.surfacedLoopId === loop.id || (loop.triggerType === "followup_due" && f.personId === loop.personId && f.dueAt <= now(store)))) f.doneAt = now(store);
}

// Labels on chats. Built-in labels are read from what Imprint already knows about a chat (TypeSafe's
// judgment when its key is set, the plain patterns otherwise); the owner can add or take off any label
// and make their own. Built-in labels are computed on every snapshot, never stored; only the owner's
// changes are (Person.labels, Person.labelsOff, Store.labels).
import { id, now } from "@/db/store";
import { ASK, readAsk } from "./asks";
import { openFollowups } from "./followups";
import { importanceOf } from "./importance";
import { freshJudgment } from "./judgments";
import type { Loop, Person, Signal, Store, UserLabel } from "./types";

export type SystemLabel = "needs_reply" | "important" | "work" | "personal" | "pitch" | "intro" | "waiting" | "bulk";

export interface LabelView {
  id: string;
  name: string;
  system: boolean;
}

export const SYSTEM_LABELS: LabelView[] = [
  { id: "needs_reply", name: "Needs reply", system: true },
  { id: "important", name: "Important", system: true },
  { id: "work", name: "Work", system: true },
  { id: "personal", name: "Personal", system: true },
  { id: "pitch", name: "Pitch", system: true },
  { id: "intro", name: "Intro", system: true },
  { id: "waiting", name: "Waiting on them", system: true },
  { id: "bulk", name: "Newsletter", system: true },
];

const SYSTEM_IDS = new Set(SYSTEM_LABELS.map((l) => l.id));
export const isSystemLabel = (labelId: string): labelId is SystemLabel => SYSTEM_IDS.has(labelId);

const NAME_MAX = 40;
const LABELS_MAX = 100;
const BULK_SENDER = /^(no-?reply|news|newsletter|notifications?|updates?|digest|billing|receipts?|marketing|hello|info)@/i;
const BULK_TEXT = /\b(unsubscribe|newsletter|webinar|view (it )?in (your )?browser|abmelden|se d[ée]sinscrire|% off|sale ends)\b/i;
const PITCH = /\b(we('re| are) raising|raising (a|our)|pre-?seed|seed round|our deck|pitch deck|investor deck)/i;
const INTRO = /\b(intro|introduce|introduction|connect (me|you) with|vorstellen|bekannt machen|mettre en relation|pr[ée]senter)/i;

function chatOf(store: Store, person: Person): Signal[] {
  return store.signals.filter((s) => s.personId === person.id && s.channel !== "granola" && s.channel !== "gcal").sort((a, b) => a.occurredAt - b.occurredAt);
}

/** Their messages since the owner's last one. */
function trailingInbound(chat: Signal[]): Signal[] {
  const out: Signal[] = [];
  for (let i = chat.length - 1; i >= 0 && chat[i].direction === "inbound"; i--) out.unshift(chat[i]);
  return out;
}

/** The built-in labels that fit this chat, before the owner's own changes. */
export function autoLabels(store: Store, person: Person, loop: Loop | null, t = now(store)): SystemLabel[] {
  const chat = chatOf(store, person);
  const last = chat[chat.length - 1];
  if (!last) return [];
  const out = new Set<SystemLabel>();
  const j = freshJudgment(store, person);
  const inbound = chat.filter((s) => s.direction === "inbound");
  const theirs = inbound.map((s) => s.rawText).join("\n");
  const bulk = j?.bulk === "yes" || person.identifiers.emails.some((e) => BULK_SENDER.test(e)) || (!!inbound.length && BULK_TEXT.test(inbound[inbound.length - 1].rawText));
  if (bulk) {
    out.add("bulk");
    return [...out];
  }
  out.add(person.scope === "work" ? "work" : "personal");
  const imp = importanceOf(store, person, loop, t);
  if (imp.important) out.add("important");

  const pending = trailingInbound(chat);
  if (pending.length && (!person.group || imp.important)) {
    const texts = pending.map((s) => s.rawText);
    const asks = j && j.by !== "patterns" && j.asks !== "unsure" ? j.asks === "yes" : readAsk(texts)?.key === "ask";
    if (asks) out.add("needs_reply");
  }
  if (!pending.length && last.direction === "outbound") {
    const owed = openFollowups(store, person.id).some((f) => f.kind === "waiting");
    if (owed || loop?.state === "waiting_on" || ASK.test(last.rawText)) out.add("waiting");
  }
  if (!person.group) {
    const kind = j?.kind ?? null;
    const pitched = store.artifacts.some((a) => a.kind === "archive_cold_pitch" && store.loops.some((l) => l.id === a.loopId && l.personId === person.id));
    const colleague = !!person.identifiers.slack?.length && !person.identifiers.emails.length && !person.identifiers.phones.length && !person.identifiers.linkedin.length;
    if (!colleague && (kind === "pitch" || kind === "warm_pitch" || pitched || (!kind && person.scope === "work" && chat[0].direction === "inbound" && PITCH.test(theirs)))) out.add("pitch");
    if (kind === "intro_request" || kind === "warm_pitch" || (!kind && INTRO.test(theirs))) out.add("intro");
  }
  return [...out];
}

/** The labels a chat shows: built-in ones the owner didn't take off, plus the ones they added. */
export function labelsOf(store: Store, person: Person, loop: Loop | null, t = now(store)): string[] {
  const off = new Set(person.labelsOff ?? []);
  const own = (person.labels ?? []).filter((l) => isSystemLabel(l) || store.labels?.some((u) => u.id === l));
  return [...new Set([...autoLabels(store, person, loop, t).filter((l) => !off.has(l)), ...own])];
}

export function allLabels(store: Store): LabelView[] {
  return [...SYSTEM_LABELS, ...(store.labels ?? []).map((l) => ({ id: l.id, name: l.name, system: false }))];
}

function cleanName(store: Store, name: unknown, except?: string): string {
  const n = String(name ?? "").replace(/\s+/g, " ").trim().slice(0, NAME_MAX);
  if (!n) throw new Error("A label needs a name");
  if (allLabels(store).some((l) => l.id !== except && l.name.toLowerCase() === n.toLowerCase())) throw new Error(`There is already a label called ${n}`);
  return n;
}

export function createLabel(store: Store, name: unknown): UserLabel {
  store.labels ??= [];
  if (store.labels.length >= LABELS_MAX) throw new Error(`At most ${LABELS_MAX} labels`);
  const label: UserLabel = { id: id("lbl"), name: cleanName(store, name), createdAt: now(store) };
  store.labels.push(label);
  return label;
}

function ownLabel(store: Store, labelId: unknown): UserLabel {
  const label = store.labels?.find((l) => l.id === labelId);
  if (!label) throw new Error(isSystemLabel(String(labelId)) ? "Built-in labels can't be renamed or deleted" : "Label not found");
  return label;
}

export function renameLabel(store: Store, labelId: unknown, name: unknown): UserLabel {
  const label = ownLabel(store, labelId);
  label.name = cleanName(store, name, label.id);
  return label;
}

export function deleteLabel(store: Store, labelId: unknown) {
  const label = ownLabel(store, labelId);
  store.labels = store.labels!.filter((l) => l !== label);
  for (const p of store.people) if (p.labels?.includes(label.id)) p.labels = p.labels.filter((l) => l !== label.id);
  for (const f of store.savedFilters ?? []) if (f.filter.labels?.includes(label.id)) f.filter.labels = f.filter.labels.filter((l) => l !== label.id);
}

/** The owner adds (on) or takes off (off) a label on one chat. */
export function setLabel(store: Store, person: Person, labelId: unknown, on: boolean) {
  const l = String(labelId ?? "");
  if (!isSystemLabel(l)) ownLabel(store, l);
  const has = (xs: string[] | undefined) => !!xs?.includes(l);
  const without = (xs: string[] | undefined) => (xs ?? []).filter((x) => x !== l);
  if (on) {
    person.labelsOff = without(person.labelsOff);
    if (!has(person.labels)) person.labels = [...(person.labels ?? []), l];
  } else {
    person.labels = without(person.labels);
    if (isSystemLabel(l) && !has(person.labelsOff)) person.labelsOff = [...(person.labelsOff ?? []), l];
  }
}

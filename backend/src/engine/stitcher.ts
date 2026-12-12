import { activeLoopFor, assertSingleActiveLoop, matchNever } from "@/db/guards";
import { id, log, now } from "@/db/store";
import { createColdPitchLoop, prepLoop, refreshLoop } from "./executor";
import { triage } from "./triage";
import { shareFromLinked } from "./links";
import type { Channel, Identifiers, Loop, Person, RawSignal, Scope, Signal, Store } from "./types";

const PERSONAL_DOMAINS = ["gmail.com", "icloud.com", "me.com", "hotmail.com", "outlook.com", "yahoo.com", "proton.me"];

export function normPhone(p: string) {
  const digits = p.replace(/[^\d+]/g, "");
  return digits.startsWith("+") ? digits : `+${digits.replace(/^00/, "")}`;
}

export function normLinkedin(u: string) {
  const m = u.toLowerCase().match(/linkedin\.com\/in\/([^/?#]+)/);
  return m ? m[1] : u.toLowerCase().replace(/^@/, "");
}

function keysOf(from: RawSignal["from"]): Identifiers {
  return {
    emails: from.email ? [from.email.toLowerCase()] : [],
    phones: from.phone ? [normPhone(from.phone)] : [],
    linkedin: from.linkedin ? [normLinkedin(from.linkedin)] : [],
    names: from.name ? [from.name.toLowerCase()] : [],
    slack: from.slack ? [from.slack] : [],
    whatsapp: from.whatsapp ? [from.whatsapp] : [],
    groups: from.group ? [from.group] : [],
  };
}

function overlaps(a: Identifiers, b: Identifiers, useNames: boolean) {
  const hit = (x: string[], y: string[]) => x.some((v) => y.includes(v));
  return hit(a.emails, b.emails) || hit(a.phones, b.phones) || hit(a.linkedin, b.linkedin) || hit(a.slack ?? [], b.slack ?? []) || hit(a.whatsapp ?? [], b.whatsapp ?? []) || hit(a.groups ?? [], b.groups ?? []) || (useNames && hit(a.names, b.names));
}

function crmMatch(store: Store, keys: Identifiers) {
  return Object.values(store.crm).find((r) => keys.emails.includes((r.fields.Email ?? "").toLowerCase()));
}

/** The app a channel's messages are a conversation on; none for Calendar and Granola. */
export function appOf(channel: Channel): Person["app"] {
  return channel === "gmail" || channel === "whatsapp" || channel === "linkedin" || channel === "slack" ? channel : undefined;
}

/** A display name that is really a phone number, an email address or nothing ("Unknown"). */
export function looksUnnamed(name: string): boolean {
  return !name || name === "Unknown" || /^\+?[\d\s().-]{5,}$/.test(name) || /^[^\s@]+@[^\s@]+$/.test(name);
}

export function resolvePerson(store: Store, signal: RawSignal): Person {
  const keys = keysOf(signal.from);
  // A group is only ever its own group: never matched to a person by name, and no person to it.
  const useNames = !signal.from.group && (signal.channel === "granola" || signal.channel === "gcal" || signal.channel === "linkedin");
  // Gmail: one person per account. A message matches the person of its own account, or claims someone
  // met elsewhere first (Calendar, Granola) who has no account yet; people of other accounts are linked, not matched.
  const gmailAccount = signal.channel === "gmail" ? signal.account : undefined;
  // One person per app too: the same email on Gmail and Slack is two conversations, linked (links.ts).
  // Calendar and Granola have no conversation of their own: they go to whoever matches.
  const app = appOf(signal.channel);
  const fits = (p: Person) => (!gmailAccount || !p.account || p.account === gmailAccount) && (!app || !p.app || p.app === app);
  const candidates = store.people.filter((p) => !!p.group === !!signal.from.group && fits(p) && overlaps(p.identifiers, keys, useNames));
  const sameApp = app ? candidates.filter((p) => p.app === app) : candidates;
  let person = gmailAccount ? (sameApp.find((p) => p.account === gmailAccount) ?? candidates.find((p) => p.account === gmailAccount) ?? sameApp[0] ?? candidates[0]) : (sameApp[0] ?? candidates[0]);
  if (person) {
    if (gmailAccount && !person.account) person.account = gmailAccount;
    if (app && !person.app) person.app = app;
    for (const k of ["emails", "phones", "linkedin", "names", "slack", "whatsapp", "groups"] as const)
      for (const v of keys[k] ?? []) if (!(person.identifiers[k] ??= []).includes(v)) person.identifiers[k].push(v);
    // Chat apps often learn a contact's name after the first messages (WhatsApp: from the phone's contacts).
    if (signal.from.name && looksUnnamed(person.displayName) && !looksUnnamed(signal.from.name)) person.displayName = signal.from.name;
    return person;
  }
  const crm = crmMatch(store, keys);
  const domain = keys.emails[0]?.split("@")[1];
  const linkedinOnly = signal.channel === "linkedin" && !keys.phones.length && !keys.emails.length;
  const scope: Scope = crm || (domain && !PERSONAL_DOMAINS.includes(domain)) || linkedinOnly || signal.channel === "slack" ? "work" : "personal";
  person = {
    id: id("per"),
    displayName: signal.from.name ?? signal.from.email ?? signal.from.phone ?? "Unknown",
    company: signal.from.company,
    scope,
    crmRecordId: scope === "work" ? (crm?.id ?? null) : null,
    identifiers: keys,
    vipScore: 0.5,
    hue: Math.floor(Math.random() * 360),
    ...(gmailAccount ? { account: gmailAccount } : {}),
    ...(app ? { app } : {}),
    // Groups: personal, like unknown phone contacts; Slack is work (as for Slack people).
    ...(signal.from.group ? { group: true, scope: (signal.channel === "slack" ? "work" : "personal") as Scope, crmRecordId: null } : {}),
  };
  store.people.push(person);
  shareFromLinked(store, person);
  return person;
}

// A message the owner sent from Imprint is recorded at once ("sent-…"); the chat sends it back a moment
// later under its real id. Same channel, same text, close in time: that is the same message.
const ECHO_MS = 15 * 60_000;
const sameText = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();

function ownEcho(store: Store, signal: RawSignal) {
  if (signal.direction !== "outbound") return undefined;
  return store.signals.find(
    (s) => s.channel === signal.channel && s.direction === "outbound" && s.externalId.startsWith("sent-") && Math.abs(s.occurredAt - signal.occurredAt) < ECHO_MS && sameText(s.rawText, signal.text),
  );
}

/** Drop sends recorded twice before echoes were recognised (once, at start; cheap when there are none). */
export function dropEchoedSends(store: Store): number {
  const echoed = new Set(
    store.signals
      .filter((s) => s.direction === "outbound" && s.externalId.startsWith("sent-"))
      .filter((s) => store.signals.some((o) => o !== s && o.personId === s.personId && o.channel === s.channel && o.direction === "outbound" && !o.externalId.startsWith("sent-") && Math.abs(o.occurredAt - s.occurredAt) < ECHO_MS && sameText(o.rawText, s.rawText))),
  );
  if (echoed.size) store.signals = store.signals.filter((s) => !echoed.has(s));
  return echoed.size;
}

export type IngestOutcome = "duplicate" | "never" | "dropped" | "appended" | "created" | "handled";

export function ingest(store: Store, signal: RawSignal): { outcome: IngestOutcome; loop?: Loop } {
  const seen = store.signals.find((s) => s.channel === signal.channel && s.externalId === signal.externalId);
  if (seen) {
    // Read again (a catch-up): keep what the first read did not know yet.
    if (signal.authorId && !seen.authorId) seen.authorId = signal.authorId;
    if (signal.author && (!seen.author || looksUnnamed(seen.author))) seen.author = signal.author;
    if (signal.toYou) seen.toYou = true;
    if (signal.replyTo && !seen.replyTo) seen.replyTo = signal.replyTo;
    // Photos and files older versions skipped or did not keep.
    if (signal.media?.length && !seen.media?.length) {
      seen.media = signal.media;
      if (signal.mediaText) seen.mediaText = true;
      if (!seen.rawText.trim()) seen.rawText = signal.text;
    }
    log(store, "dedupe", `Duplicate ${signal.channel} signal ${signal.externalId} ignored`);
    return { outcome: "duplicate" };
  }
  const echo = ownEcho(store, signal);
  if (echo) {
    echo.externalId = signal.externalId;
    echo.occurredAt = signal.occurredAt;
    if (signal.replyTo) echo.replyTo ??= signal.replyTo;
    return { outcome: "duplicate" };
  }
  const rule = matchNever(store, signal);
  if (rule) {
    log(store, "never_drop", `Dropped ${signal.channel} from ${signal.from.name ?? signal.from.email}: ${rule.plainEnglish}`);
    return { outcome: "never" };
  }
  const known = store.people.some((p) => overlaps(p.identifiers, keysOf(signal.from), false));
  const person = resolvePerson(store, signal);
  const stored: Signal = {
    id: id("sig"),
    personId: person.id,
    channel: signal.channel,
    direction: signal.direction,
    externalId: signal.externalId,
    occurredAt: signal.occurredAt,
    rawText: signal.text,
    subject: signal.subject,
    ...(signal.author ? { author: signal.author } : {}),
    ...(signal.authorId ? { authorId: signal.authorId } : {}),
    ...(signal.toYou ? { toYou: true } : {}),
    ...(signal.media?.length ? { media: signal.media } : {}),
    ...(signal.mediaText ? { mediaText: true } : {}),
    ...(signal.replyTo ? { replyTo: signal.replyTo } : {}),
  };
  store.signals.push(stored);
  if (signal.history) return { outcome: "appended" };
  // A new message brings an archived conversation back, except WhatsApp and LinkedIn: there it stays
  // archived, as in WhatsApp ("Keep chats archived"); archive follows the app (matrix/remote-state.ts).
  if (stored.direction === "inbound" && person.archivedAt && signal.channel !== "whatsapp" && signal.channel !== "linkedin") {
    person.archivedAt = undefined;
    log(store, "ingest", `${person.displayName}: unarchived by a new ${signal.channel} message (${signal.externalId})`);
  }
  log(store, "ingest", `${signal.channel} ${signal.direction} · ${person.displayName}`);

  const t = triage(signal, known);
  if (!t.actionable) {
    log(store, "triage_drop", `${person.displayName}: ${t.reason}`);
    return { outcome: "dropped" };
  }
  if (t.coldPitch) {
    const loop = createColdPitchLoop(store, person, signal);
    stored.loopId = loop.id;
    return { outcome: loop.state === "handled_silent" ? "handled" : "created", loop };
  }

  const existing = activeLoopFor(store, person.id);
  if (existing) {
    stored.loopId = existing.id;
    if (signal.prep) refreshLoop(store, existing, person, signal.prep);
    existing.updatedAt = now(store);
    log(store, "dedupe", `Appended to ${person.displayName}'s open card`);
    assertSingleActiveLoop(store, person.id);
    return { outcome: "appended", loop: existing };
  }

  const loop: Loop = {
    id: id("loop"),
    personId: person.id,
    state: "prepping",
    triggerType: t.trigger,
    summary: signal.subject ?? signal.text.slice(0, 80),
    priorityScore: 0.5,
    createdAt: now(store),
    updatedAt: now(store),
  };
  store.loops.push(loop);
  stored.loopId = loop.id;
  for (const s of store.signals) if (s.personId === person.id && !s.loopId) s.loopId = loop.id;
  if (signal.prep) prepLoop(store, loop, person, { ...signal.prep, trigger: signal.prep.trigger ?? t.trigger });
  else loop.state = "ready";
  assertSingleActiveLoop(store, person.id);
  return { outcome: loop.state === "handled_silent" ? "handled" : "created", loop };
}

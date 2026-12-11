// People linked across conversations: the same someone in several of the owner's Gmail accounts, or on
// several apps (Gmail and Slack by email, WhatsApp by phone, LinkedIn by profile). Each stays their own
// conversation; the chat shows the others ("also on Slack"). Worked out when needed, never stored, so a
// disconnected account or an edited address needs no clean-up. Linked people share facts, importance and
// the CRM record (the CRM only with work people); the conversation and tone stay their own, and so does
// the scope across the owner's Gmail accounts.
// A LinkedIn contact usually has no email or phone: there, the same full name links too, for showing
// only (nothing is shared on a name).
import type { Person, Store } from "./types";

const strong = (a: Person, b: Person) => {
  const has = (x: string[] | undefined, y: string[] | undefined) => !!x?.length && !!y?.length && x.some((v) => y.includes(v));
  return has(a.identifiers.emails, b.identifiers.emails) || has(a.identifiers.phones, b.identifiers.phones) || has(a.identifiers.linkedin, b.identifiers.linkedin) || has(a.identifiers.slack, b.identifiers.slack);
};

const fullName = (p: Person) => {
  const n = p.displayName.trim().toLowerCase().replace(/\s+/g, " ");
  return n.includes(" ") ? n : null;
};

const byName = (a: Person, b: Person) => (a.app === "linkedin" || b.app === "linkedin") && a.app !== b.app && !!fullName(a) && fullName(a) === fullName(b);

/** names: also LinkedIn people with the same full name (to show, never to share). */
export function linkedPeople(store: Store, person: Person, opts: { names?: boolean } = {}): Person[] {
  if (person.group || person.sample) return [];
  return store.people.filter((p) => p.id !== person.id && !p.group && !p.sample && (strong(person, p) || (opts.names && byName(person, p))));
}

/**
 * A newly met person takes what their linked people already share. Their scope too when it is the same
 * someone on another app (WhatsApp after a work email is still work); not across the owner's own Gmail
 * accounts, where a personal and a work account are the owner's own split.
 */
export function shareFromLinked(store: Store, person: Person) {
  const otherApp = linkedPeople(store, person).find((o) => o.app && person.app && o.app !== person.app);
  if (otherApp && !person.scopeBy) person.scope = otherApp.scope;
  // The same face in every app: their other conversation's colour.
  const any = linkedPeople(store, person)[0];
  if (any) person.hue = any.hue;
  for (const other of linkedPeople(store, person)) {
    if (other.importance && !person.importance) person.importance = other.importance;
    if (other.memory && !person.memory) person.memory = { ...other.memory, facts: [...other.memory.facts] };
    if (other.crmRecordId && !person.crmRecordId && person.scope === "work") person.crmRecordId = other.crmRecordId;
  }
}

/** The owner marked one of them important or Other: all of them. */
export function shareImportance(store: Store, person: Person) {
  for (const other of linkedPeople(store, person)) other.importance = person.importance;
}

/** A CRM record attached to one: the linked work people too (personal contacts never reach the CRM). */
export function shareCrm(store: Store, person: Person) {
  for (const other of linkedPeople(store, person)) if (other.scope === "work") other.crmRecordId = person.crmRecordId;
}

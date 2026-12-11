// One person per app (once, at start): someone who was one conversation across apps (Gmail and Slack by
// the same email, WhatsApp and LinkedIn by the same name) becomes one conversation per app, linked
// (links.ts). Each takes its own messages, cards and promises; what was learned about the person (facts,
// importance, labels, scope) goes to all of them. New messages are matched per app (stitcher.ts).
import { id, log } from "@/db/store";
import { appOf } from "./stitcher";
import type { Identifiers, Person, Store } from "./types";

type App = NonNullable<Person["app"]>;

/** The addresses of a person that belong to one app. Names stay with everyone. */
function idsFor(i: Identifiers, app: App): Identifiers {
  return {
    emails: app === "gmail" || app === "slack" ? [...i.emails] : [],
    phones: app === "whatsapp" ? [...i.phones] : [],
    linkedin: app === "linkedin" ? [...i.linkedin] : [],
    names: [...i.names],
    slack: app === "slack" ? [...(i.slack ?? [])] : [],
    whatsapp: app === "whatsapp" ? [...(i.whatsapp ?? [])] : [],
    groups: (i.groups ?? []).filter((g) => g.startsWith(`${app}-`)),
  };
}

export function splitAcrossApps(store: Store): number {
  if (store.appsV === 1) return 0;
  let made = 0;
  for (const person of [...store.people]) {
    if (person.group || person.sample) continue;
    const mine = store.signals.filter((s) => s.personId === person.id);
    const apps = [...new Set(mine.map((s) => appOf(s.channel)).filter((a): a is App => !!a))];
    if (apps.length <= 1) {
      if (apps[0] && !person.app) person.app = apps[0];
      continue;
    }
    // Gmail keeps the person (their Gmail account, sends and threads); otherwise the app they wrote on last.
    const keep: App = apps.includes("gmail") ? "gmail" : (appOf([...mine].sort((a, b) => b.occurredAt - a.occurredAt).find((s) => appOf(s.channel))!.channel) as App);
    const ids = person.identifiers;
    for (const app of apps.filter((a) => a !== keep)) {
      const other: Person = {
        ...person,
        id: id("per"),
        app,
        account: undefined,
        identifiers: idsFor(ids, app),
        memory: person.memory ? { ...person.memory, facts: [...person.memory.facts] } : undefined,
        labels: person.labels ? [...person.labels] : undefined,
        labelsOff: person.labelsOff ? [...person.labelsOff] : undefined,
        judgment: undefined,
        crmRecordId: person.scope === "work" ? person.crmRecordId : null,
      };
      store.people.push(other);
      const moved = new Set<string>();
      for (const s of mine) if (appOf(s.channel) === app) {
        s.personId = other.id;
        moved.add(s.id);
      }
      // A card goes with its messages: when every message it came from is on this app.
      for (const loop of store.loops.filter((l) => l.personId === person.id)) {
        const of = store.signals.filter((s) => s.loopId === loop.id);
        if (of.length && of.every((s) => moved.has(s.id))) {
          loop.personId = other.id;
          for (const r of store.receipts.filter((x) => x.loopId === loop.id)) r.personId = other.id;
        }
      }
      for (const f of store.followups ?? []) if (f.personId === person.id && moved.has(f.signalId)) f.personId = other.id;
      made++;
    }
    person.app = keep;
    person.identifiers = idsFor(ids, keep);
    if (keep !== "gmail") person.account = undefined;
    person.judgment = undefined;
  }
  store.appsV = 1;
  if (made) log(store, "execute", `Split ${made} conversations that mixed apps: one per app now, linked`);
  return made;
}

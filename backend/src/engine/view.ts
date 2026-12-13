import { now } from "@/db/store";
import { accountStep, remoteAvailable, remoteView } from "@/remote/remote";
import { gmailStatus } from "@/mail/accounts";
import { linkedPeople } from "./links";
import { sendsView } from "./sending";
import { labelStatus } from "@/labels/labeller";
import { slackStatus } from "@/integrations/slack";
import { importing, loginView } from "@/bridges/login";
import { demoInbox, inboxConfigured } from "@/config";
import { matrixStatus } from "@/matrix/client";
import { drafter } from "@/integrations/claude";
import { typesafeMode } from "./judgments";
import { daemonKnown } from "@/integrations/imprint";
import { openFollowups } from "./followups";
import { importanceOf, promiseOvertaken } from "./importance";
import { jobsView } from "./jobs";
import { allLabels, labelsOf } from "./labels";
import type { Artifact, Channel, Loop, Person, Receipt, Signal, Store } from "./types";
import { isDryRun } from "@/db/guards";
import { notWatched } from "./watch";

export type Category = "work" | "personal" | "updates";

export interface ChatMeta {
  category: Category;
  unread: boolean;
  snoozed: boolean;
  archived: boolean;
  /** No AI on this conversation (engine/watch.ts); `watch` is the owner's own choice if they made one. */
  notWatched: boolean;
  watch?: "on" | "off";
  mutedRemote: boolean;
  important: boolean;
  reason: string;
  reasonBy: "you" | "imprint";
  inGmail: boolean;
  /** The same person's other conversations: in the owner's other Gmail accounts, or on other apps (links.ts). */
  linked: { id: string; account?: string; app?: Person["app"]; displayName: string }[];
  /** Built-in and own label ids on this chat (labels.ts). */
  labels: string[];
}

export interface CardView {
  loop: Loop;
  person: Person;
  artifacts: Artifact[];
  proof: Signal[];
  channels: Channel[];
  receipts: Receipt[];
  meta: ChatMeta;
}

/** Messages per chat sent to the page (the page reloads the state every few seconds). */
const PROOF_MAX = 60;

const UPDATES = /^(no-?reply|news|newsletter|notifications?|updates?|digest|billing|receipts?)@/i;

function metaFor(store: Store, person: Person, proof: Signal[], loop: Loop | null): ChatMeta {
  const loopIds = store.loops.filter((l) => l.personId === person.id).map((l) => l.id);
  const pitch = store.artifacts.some((a) => a.kind === "archive_cold_pitch" && loopIds.includes(a.loopId));
  const category: Category = pitch || person.identifiers.emails.some((e) => UPDATES.test(e)) ? "updates" : person.scope;
  const last = proof[proof.length - 1];
  const t = now(store);
  const imp = importanceOf(store, person, loop, t);
  return {
    inGmail: !person.sample && proof.some((s) => s.channel === "gmail") && gmailStatus().connected,
    linked: linkedPeople(store, person, { names: true }).map((p) => ({ id: p.id, account: p.account, app: p.app, displayName: p.displayName })),
    important: imp.important,
    reason: imp.reason,
    reasonBy: imp.by,
    category,
    unread: !!last && last.direction === "inbound" && last.occurredAt > (person.readAt ?? 0),
    snoozed: !!person.snoozedUntil && person.snoozedUntil > t,
    archived: !!person.archivedAt,
    notWatched: notWatched(person),
    watch: person.watch,
    mutedRemote: !!person.mutedRemote,
    labels: labelsOf(store, person, loop, t),
  };
}

function card(store: Store, loop: Loop): CardView | null {
  const person = store.people.find((p) => p.id === loop.personId);
  if (!person) return null;
  const artifacts = store.artifacts.filter((a) => a.loopId === loop.id);
  const proof = store.signals.filter((s) => s.personId === person.id).sort((a, b) => a.occurredAt - b.occurredAt).slice(-PROOF_MAX);
  const channels = [...new Set(proof.map((s) => s.channel))];
  if (artifacts.some((a) => a.kind === "crm_update")) channels.push("attio");
  const receipts = store.receipts.filter((r) => r.personId === person.id);
  const shown = loop.decayLabel && promiseOvertaken(store, loop) ? { ...loop, decayLabel: undefined } : loop;
  return { loop: shown, person, artifacts, proof, channels, receipts, meta: metaFor(store, person, proof, loop) };
}

const RANK: Record<Loop["state"], number> = {
  needs_clarify: 0,
  ready: 0,
  prepping: 0,
  executing: 0,
  waiting_on: 1,
  handled_silent: 2,
  dismissed: 3,
  ingesting: 3,
};

export function cardFor(store: Store, personId: string): CardView | null {
  const loops = store.loops.filter((l) => l.personId === personId).sort((a, b) => RANK[a.state] - RANK[b.state] || b.updatedAt - a.updatedAt);
  if (loops[0]) return card(store, loops[0]);
  const person = store.people.find((p) => p.id === personId);
  if (!person) return null;
  const proof = store.signals.filter((s) => s.personId === person.id).sort((a, b) => a.occurredAt - b.occurredAt).slice(-PROOF_MAX);
  return { loop: null as unknown as Loop, person, artifacts: [], proof, channels: [...new Set(proof.map((s) => s.channel))], receipts: [], meta: metaFor(store, person, proof, null) };
}

export function snapshot(store: Store) {
  const t = now(store);
  const open = store.loops
    .filter((l) => l.state === "ready" || l.state === "needs_clarify")
    .sort((a, b) => (a.decayAt ?? Infinity) - (b.decayAt ?? Infinity) || b.priorityScore - a.priorityScore)
    .map((l) => card(store, l))
    .filter((c): c is CardView => !!c);
  const waiting = store.loops
    .filter((l) => l.state === "waiting_on")
    .sort((a, b) => (a.waitingNudgeAt ?? 0) - (b.waitingNudgeAt ?? 0))
    .map((l) => card(store, l))
    .filter((c): c is CardView => !!c);
  const chats = store.people
    .map((p) => cardFor(store, p.id))
    .filter((c): c is CardView => !!c && c.proof.length > 0)
    .sort((a, b) => b.proof[b.proof.length - 1].occurredAt - a.proof[a.proof.length - 1].occurredAt);
  return {
    now: t,
    onboarded: store.onboarded,
    owner: store.owner,
    ready: open.slice(0, 5),
    more: open.slice(5),
    waiting,
    chats,
    jobs: jobsView(store),
    receipts: store.receipts.map((r) => ({ ...r, person: store.people.find((p) => p.id === r.personId) })),
    lenses: store.lenses,
    neverRules: store.neverRules,
    accounts: store.accounts,
    examples: store.examples,
    patterns: store.shadowPatterns,
    precedents: store.precedents.slice(0, 50),
    debug: store.debug.slice(0, 200),
    outbox: store.outbox.slice(0, 50),
    crm: store.crm,
    simulationsRun: store.simulationsRun,
    followups: openFollowups(store).map((f) => ({ ...f, person: store.people.find((p) => p.id === f.personId)?.displayName ?? "" })),
    sampleOn: !!store.sample?.on,
    live: !!store.chatRoutes,
    /** Photos of the people writing in group chats, by Signal.authorId (GET /api/media?avatar=1). */
    avatars: store.avatars ?? {},
    /** WhatsApp group authors known only by their number: the name they set for themselves, by Signal.authorId. */
    aliases: store.aliases ?? {},
    imprintConnected: daemonKnown(),
    gmail: (() => {
      const g = gmailStatus();
      return { ...g, accounts: g.accounts.map((a) => ({ ...a, labels: labelStatus(a.email) })) };
    })(),
    gmailSends: sendsView(store),
    // Wrong pairing codes typed on a phone, not yet dismissed (desktop app's own inbox only).
    phoneAlerts: remoteAvailable() ? remoteView().alerts : [],
    // First launch of the desktop app: the account screen, then (if skipped) the email screen.
    accountStep: accountStep(),
    slack: slackStatus(),
    // Was "unipile" / "beeperOn" in imprint-inbox: WhatsApp and LinkedIn now come through the inbox's bridges.
    bridges: bridgesStatus(),
    setup: { sorting: typesafeMode(), drafts: drafter(), testMode: isDryRun(), demo: demoInbox() },
    importanceLearned: store.importanceLearned ?? {},
    labels: allLabels(store),
    savedFilters: store.savedFilters ?? [],
  };
}

function bridgesStatus() {
  if (demoInbox()) {
    const connected = { state: "connected" as const, name: process.env.IMPRINT_DEMO_NAME ?? "Demo" };
    return { configured: true as const, whatsapp: connected as ReturnType<typeof loginView>, linkedin: connected as ReturnType<typeof loginView>, importing: { whatsapp: false, linkedin: false }, lastSyncAt: Date.now(), error: undefined, rooms: undefined, chats: undefined };
  }
  if (!inboxConfigured()) return { configured: false as const };
  const m = matrixStatus();
  return { configured: true as const, whatsapp: loginView("whatsapp"), linkedin: loginView("linkedin"), importing: { whatsapp: importing("whatsapp", m.lastNewRoomAt), linkedin: importing("linkedin", m.lastNewRoomAt) }, lastSyncAt: m.lastSyncAt || undefined, error: m.error, rooms: m.rooms, chats: m.chats };
}

export type Snapshot = ReturnType<typeof snapshot>;

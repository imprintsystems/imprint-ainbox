import { autoDrafts } from "@/config";
import { log } from "@/db/store";
import { saveStore } from "@/db/persist";
import { autoDraft, followupInstruction } from "@/engine/executor";
import { scanChat, scanChatByRules, surfaceDue, tidyTitle } from "@/engine/followups";
import { notWatched } from "@/engine/watch";
import { importanceOf, refreshMemory } from "@/engine/importance";
import { judgeAll, typesafeMode, type Ask } from "@/engine/judgments";
import { ACTIVE_STATES, type Loop, type Person, type RawSignal, type Store } from "@/engine/types";
import { daemonKnown, recall } from "./imprint";

// What every chat source does after reading: open or close cards, draft what matters, look for promises.
// (Was the second half of beeper.ts in imprint-inbox; Beeper itself is gone, chats come from Matrix.)

const OPEN_DAYS = 7;
const tried = new Set<string>();

function dropUnaskedDrafts(store: Store, loop: Loop) {
  if (loop.handoff) return;
  store.artifacts = store.artifacts.filter((a) => a.loopId !== loop.id || !!a.executedAt);
}

export async function draftImportant(store: Store, open: { loop: Loop; person: Person }[], look = recall, connected = daemonKnown, ask?: Ask | null) {
  await Promise.all(store.people.filter((p) => !p.sample && !notWatched(p)).map((p) => refreshMemory(store, p, look, connected)));
  await judgeAll(store, open.filter((o) => o.loop.triggerType !== "followup_due").map((o) => o.person), ask);
  if ((store.importanceV ?? 0) < 2) {
    for (const f of store.followups ?? []) {
      f.title = tidyTitle(f.title, f.quote);
      const loop = f.surfacedLoopId && store.loops.find((l) => l.id === f.surfacedLoopId);
      if (loop) loop.summary = f.title;
    }
    for (const { loop, person } of open) if (loop.state === "ready" && !importanceOf(store, person, loop).important) dropUnaskedDrafts(store, loop);
    store.importanceV = 2;
  }
  if ((store.importanceV ?? 0) < 3) {
    for (const { loop, person } of open) if (loop.triggerType === "followup_due" && loop.state === "ready" && !importanceOf(store, person, loop).important) dropUnaskedDrafts(store, loop);
    store.importanceV = 3;
  }
  if (!autoDrafts()) return;
  const drafts: Promise<void>[] = [];
  for (const { loop, person } of open) {
    if (loop.state !== "ready" || tried.has(loop.id) || store.artifacts.some((a) => a.loopId === loop.id)) continue;
    if (!importanceOf(store, person, loop).important || notWatched(person)) continue;
    tried.add(loop.id);
    drafts.push(autoDraft(store, loop, person, followupInstruction(store, loop)));
  }
  await Promise.all(drafts);
}

export function openOrClose(store: Store, last: RawSignal, open: { loop: Loop; person: Person }[]) {
  const personId = store.signals.find((x) => x.channel === last.channel && x.externalId === last.externalId)?.personId;
  const person = store.people.find((p) => p.id === personId);
  const loop = person && store.loops.find((l) => l.personId === person.id && ACTIVE_STATES.includes(l.state));
  if (!loop || !person) return;
  // Group chatter makes no card; only messages about the owner do (see groupImportance).
  if (person.group && !importanceOf(store, person, loop).important && !loop.handoff) {
    loop.state = "dismissed";
    return;
  }
  if ((last.direction === "outbound" || last.occurredAt < Date.now() - OPEN_DAYS * 86_400_000) && loop.triggerType === "inbound_push" && !loop.handoff) {
    loop.state = "dismissed";
    return;
  }
  open.push({ loop, person });
}

/** Sort the open conversations again (and draft what matters): after "Sort and draft" is switched on, or the sorter changed. */
export async function resortOpen(store: Store) {
  if (store.owner.plain) return;
  const open = store.loops
    .filter((l) => l.state === "ready" && l.triggerType !== "followup_due")
    .flatMap((loop) => {
      const person = store.people.find((p) => p.id === loop.personId && !p.sample && !p.group);
      return person && person.judgment?.mode !== typesafeMode() ? [{ loop, person }] : [];
    });
  if (!open.length) return;
  await draftImportant(store, open);
  log(store, "ingest", `Sorted ${open.length} open conversations again`);
  saveStore(store);
}

export async function finishPull(store: Store, open: { loop: Loop; person: Person }[], what: string) {
  for (const loop of surfaceDue(store)) {
    const person = store.people.find((p) => p.id === loop.personId);
    if (person) open.push({ loop, person });
  }
  await draftImportant(store, open);
  log(store, "ingest", what);
  saveStore(store);
  void scanAll(store);
}

const scanning = globalThis as unknown as { __imprintScan?: Promise<void> };

function scanAll(store: Store): Promise<void> {
  if (scanning.__imprintScan) return scanning.__imprintScan;
  // Promises: one-to-one chats active in the last 14 days (not groups, not old history).
  const recent = Date.now() - 14 * 86_400_000;
  const active = new Set(store.signals.filter((s) => s.occurredAt >= recent).map((s) => s.personId));
  const queue = store.people.filter((p) => !p.sample && !p.group && active.has(p.id));
  const worker = async () => {
    for (let p = queue.shift(); p; p = queue.shift()) {
      // Not watched: promises found by patterns only, nothing sent to a model.
      if (notWatched(p)) scanChatByRules(store, p);
      else await scanChat(store, p).catch(() => undefined);
      saveStore(store);
    }
  };
  scanning.__imprintScan = Promise.all([worker(), worker()])
    .then(() => undefined)
    .finally(() => {
      scanning.__imprintScan = undefined;
    });
  return scanning.__imprintScan;
}

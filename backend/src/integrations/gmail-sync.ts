// Gmail, per connected account, in three parts:
// 1. First read: Gmail's change checkpoint (historyId) is saved, then the last 14 days go to the
//    engine (people, cards, drafts), as before.
// 2. Every ~10 s: history.list since the checkpoint (2 quota units when nothing changed). Changed
//    threads are read again, stored and given to the engine. A checkpoint Google no longer knows (404)
//    means a fresh first read.
// 3. Deep import in the background: every message, newest first, into gmail_messages only (stripped
//    text, no attachments). Resumable from the saved page, under IMPORT_UNITS_PER_MIN of Google's
//    ~15,000 units per minute per mailbox, so the checks and drafts always have room.
import { countMessages, deleteMessage, getAccount, knownIds, saveMessages, setLabels, updateSync } from "@/db/gmail-db";
import { log } from "@/db/store";
import { ingest } from "@/engine/stitcher";
import type { Loop, Person, Store } from "@/engine/types";
import { finishPull, openOrClose } from "./pipeline";
import { classifyNew, labelTick, noteGmailRelabel } from "@/labels/labeller";
import { flushLabelWrites } from "@/labels/writer";
import { getThread, gmailAccounts, gmailApi, GmailError, listThreads, signalsFromThread, threadKey, toStored, type GmailMessage, type GmailThreadData } from "./gmail";

export const CHECK_EVERY_MS = 10_000;
const LOOKBACK_DAYS = 14;
const MAX_THREADS = 50;
const PAGE = 500;
const BATCH = 10;
const importUnitsPerMin = () => Number(process.env.IMPRINT_GMAIL_IMPORT_UNITS ?? 8000);
/** After an import error that isn't a rate limit, wait this long before trying again. */
const IMPORT_RETRY_MS = 5 * 60_000;
const RATE_PAUSE_MS = 60_000;

type AccountRun = { at: number; running?: Promise<void>; importing?: Promise<void>; importRetryAt?: number; spent: { at: number; units: number }[] };
const runs: Map<string, AccountRun> = ((globalThis as unknown as { __gmailRuns?: Map<string, AccountRun> }).__gmailRuns ??= new Map());
const runOf = (account: string) => runs.get(account) ?? (runs.set(account, { at: 0, spent: [] }), runs.get(account)!);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Check every connected account (each at most every CHECK_EVERY_MS unless forced) and keep imports going. */
export function syncGmail(store: Store, force = false): Promise<void> {
  migrateThreadKeys(store);
  migratePeople(store);
  return Promise.all(gmailAccounts().map((a) => syncAccount(store, a, force))).then(() => undefined);
}

function syncAccount(store: Store, account: string, force: boolean): Promise<void> {
  const r = runOf(account);
  const row = getAccount(account);
  if (!row || row.expired) return Promise.resolve();
  if (r.running) return r.running;
  if (!force && Date.now() - r.at < CHECK_EVERY_MS) return Promise.resolve();
  r.running = (row.historyId ? pullChanges(store, account, row.historyId) : firstRead(store, account))
    .then(() => updateSync(account, { error: undefined, lastSyncAt: Date.now() }))
    .catch((e: unknown) => {
      const error = e instanceof Error ? e.message : String(e);
      if (getAccount(account)) updateSync(account, { error });
      log(store, "guard_block", `Gmail sync failed (${account}): ${error}`);
    })
    .finally(() => {
      r.at = Date.now();
      r.running = undefined;
      startImport(store, account);
      labelTick(store, account);
      void flushLabelWrites(store, account).catch((e: Error) => log(store, "guard_block", `Labels (${account}): writing to Gmail failed: ${e.message}`));
    });
  return r.running;
}

async function firstRead(store: Store, account: string) {
  const profile = await gmailApi<{ historyId: string; messagesTotal?: number }>(store, account, "GET", "users/me/profile");
  const ids = await listThreads(store, account, LOOKBACK_DAYS, MAX_THREADS);
  await feedThreads(store, account, await readThreads(store, account, ids), "read");
  // Saved only once the read worked; changes since the profile call are caught by the next check.
  updateSync(account, { historyId: profile.historyId, total: profile.messagesTotal });
}

interface HistoryPage {
  historyId?: string;
  nextPageToken?: string;
  history?: {
    messagesAdded?: { message: GmailMessage }[];
    messagesDeleted?: { message: GmailMessage }[];
    labelsAdded?: { message: GmailMessage; labelIds?: string[] }[];
    labelsRemoved?: { message: GmailMessage; labelIds?: string[] }[];
  }[];
}

async function pullChanges(store: Store, account: string, startHistoryId: string) {
  const changed = new Set<string>();
  const added: string[] = [];
  let latest = startHistoryId;
  let pageToken: string | undefined;
  do {
    const q = new URLSearchParams({ startHistoryId, maxResults: "500" });
    for (const t of ["messageAdded", "messageDeleted", "labelAdded", "labelRemoved"]) q.append("historyTypes", t);
    if (pageToken) q.set("pageToken", pageToken);
    let page: HistoryPage;
    try {
      page = await gmailApi<HistoryPage>(store, account, "GET", `users/me/history?${q}`);
    } catch (e) {
      if (e instanceof GmailError && e.status === 404) {
        log(store, "ingest", `Gmail (${account}): checkpoint too old, reading the last ${LOOKBACK_DAYS} days again`);
        return firstRead(store, account);
      }
      throw e;
    }
    for (const h of page.history ?? []) {
      for (const { message: m } of h.messagesAdded ?? [])
        if (!m.labelIds?.includes("DRAFT")) {
          changed.add(m.threadId);
          added.push(m.id);
        }
      for (const { message: m } of h.messagesDeleted ?? []) deleteMessage(account, m.id);
      // Label changes: the ones Imprint wrote come back here too and are not the owner's corrections.
      for (const [entries, present] of [[h.labelsAdded ?? [], true], [h.labelsRemoved ?? [], false]] as const)
        for (const { message: m, labelIds } of entries) {
          if (m.labelIds) setLabels(account, m.id, m.labelIds);
          if (labelIds?.length) for (const labelId of labelIds) noteGmailRelabel(account, m.id, labelId, present);
          else noteGmailRelabel(account, m.id); // which label changed unknown: still a correction on Imprint's mail
        }
    }
    latest = page.historyId ?? latest;
    pageToken = page.nextPageToken;
  } while (pageToken);
  if (changed.size) await feedThreads(store, account, await readThreads(store, account, [...changed]), "new mail in");
  updateSync(account, { historyId: latest });
  // Only new mail is labelled; in the background, so the check stays quick.
  if (added.length) void classifyNew(store, account, added).catch((e: unknown) => log(store, "guard_block", `Labels (${account}): ${e instanceof Error ? e.message : String(e)}`));
}

async function readThreads(store: Store, account: string, ids: string[]): Promise<GmailThreadData[]> {
  const threads: GmailThreadData[] = [];
  for (let i = 0; i < ids.length; i += 5) {
    const got = await Promise.all(ids.slice(i, i + 5).map((id) => getThread(store, account, id).catch((e: unknown) => (e instanceof GmailError && e.status === 404 ? null : Promise.reject(e)))));
    threads.push(...got.filter((t): t is GmailThreadData => !!t));
  }
  saveMessages(threads.flatMap((t) => (t.messages ?? []).map((m) => toStored(account, m))));
  return threads;
}

/** Threads -> the engine: the last 14 days of real conversations (bulk and automatic mail skipped). */
async function feedThreads(store: Store, account: string, threads: GmailThreadData[], what: string) {
  store.owner.email ||= account;
  store.chatRoutes ??= {};
  const own = gmailAccounts();
  const since = Date.now() - LOOKBACK_DAYS * 86_400_000;
  const read = threads
    .map((t) => signalsFromThread(t, own.length ? own : [account]))
    .map((r) => ("signals" in r ? { ...r, signals: r.signals.filter((s) => s.occurredAt >= since) } : r))
    .sort((a, b) => lastAt(a) - lastAt(b));
  const open: { loop: Loop; person: Person }[] = [];
  let skipped = 0;
  for (const r of read) {
    if ("skip" in r || !r.signals.length) {
      skipped++;
      continue;
    }
    const key = threadKey(account, r.counterpart);
    const prev = store.gmailThreads?.[key];
    store.gmailThreads = { ...store.gmailThreads, [key]: { ...r.ref, account, draftId: prev?.threadId === r.ref.threadId ? prev.draftId : undefined } };
    for (const sig of r.signals) ingest(store, { ...sig, account });
    openOrClose(store, r.signals[r.signals.length - 1], open);
  }
  await finishPull(store, open, `Gmail (${account}): ${what} ${threads.length - skipped} threads, skipped ${skipped} bulk or automatic`);
}

function lastAt(r: ReturnType<typeof signalsFromThread>) {
  return "signals" in r ? (r.signals[r.signals.length - 1]?.occurredAt ?? 0) : 0;
}

/** store.gmailThreads keys from before several accounts were just the address: they move to the first account. */
function migrateThreadKeys(store: Store) {
  const first = gmailAccounts()[0];
  if (!first || !store.gmailThreads) return;
  for (const [k, t] of Object.entries(store.gmailThreads))
    if (!k.includes(" ")) {
      delete store.gmailThreads[k];
      store.gmailThreads[threadKey(first, k)] = { ...t, account: first };
    }
}

/** Gmail people from before one-person-per-account belong to the first account (once). */
function migratePeople(store: Store) {
  const first = gmailAccounts()[0];
  if (!first || store.gmailPeopleV === 1) return;
  const viaGmail = new Set(store.signals.filter((s) => s.channel === "gmail").map((s) => s.personId));
  for (const p of store.people) if (!p.account && !p.group && viaGmail.has(p.id)) p.account = first;
  store.gmailPeopleV = 1;
}

// ---- deep import ----

function startImport(store: Store, account: string) {
  const r = runOf(account);
  const row = getAccount(account);
  if (r.importing || !row || row.importDone || row.expired || (r.importRetryAt ?? 0) > Date.now()) return;
  r.importing = importAll(store, account)
    .catch((e: unknown) => {
      r.importRetryAt = Date.now() + IMPORT_RETRY_MS;
      const error = e instanceof Error ? e.message : String(e);
      if (getAccount(account)) updateSync(account, { error: `Import paused: ${error}` });
      log(store, "guard_block", `Gmail import (${account}) paused: ${error}`);
    })
    .finally(() => {
      r.importing = undefined;
    });
}

/** Waits until `units` more fit in this account's import budget for the last minute. */
async function budget(account: string, units: number) {
  const r = runOf(account);
  for (;;) {
    const t = Date.now();
    r.spent = r.spent.filter((x) => t - x.at < 60_000);
    const used = r.spent.reduce((n, x) => n + x.units, 0);
    if (used + units <= importUnitsPerMin()) {
      r.spent.push({ at: t, units });
      return;
    }
    await sleep(Math.max(250, 60_000 - (t - r.spent[0].at)));
  }
}

/** Retries a call that Google rate-limited, after a pause; anything else goes up. */
async function patiently<T>(call: () => Promise<T>): Promise<T> {
  for (let tries = 0; ; tries++) {
    try {
      return await call();
    } catch (e) {
      if (!(e instanceof GmailError && e.rateLimited) || tries >= 5) throw e;
      await sleep(RATE_PAUSE_MS);
    }
  }
}

export async function importAll(store: Store, account: string) {
  for (;;) {
    const row = getAccount(account);
    if (!row || row.importDone || row.expired) return;
    const q = new URLSearchParams({ maxResults: String(PAGE), q: "-in:chats -in:drafts" });
    if (row.importPage) q.set("pageToken", row.importPage);
    await budget(account, 5);
    const page = await patiently(() => gmailApi<{ messages?: { id: string }[]; nextPageToken?: string }>(store, account, "GET", `users/me/messages?${q}`));
    const ids = (page.messages ?? []).map((m) => m.id);
    const known = knownIds(account, ids);
    const todo = ids.filter((id) => !known.has(id));
    for (let i = 0; i < todo.length; i += BATCH) {
      const batch = todo.slice(i, i + BATCH);
      await budget(account, 5 * batch.length);
      const got = await Promise.all(
        batch.map((id) => patiently(() => gmailApi<GmailMessage>(store, account, "GET", `users/me/messages/${encodeURIComponent(id)}?format=full`)).catch((e: unknown) => (e instanceof GmailError && e.status === 404 ? null : Promise.reject(e)))),
      );
      // Disconnected meanwhile: keep nothing of it.
      if (!getAccount(account)) return;
      saveMessages(got.filter((m): m is GmailMessage => !!m).map((m) => toStored(account, m)));
      updateSync(account, { imported: countMessages(account) });
    }
    if (!getAccount(account)) return;
    updateSync(account, { importPage: page.nextPageToken ?? "", importDone: !page.nextPageToken, imported: countMessages(account) });
    if (!page.nextPageToken) log(store, "ingest", `Gmail (${account}): import done, ${countMessages(account)} messages`);
  }
}

/** For tests: forget the in-memory timers (what is saved in the tables stays). */
export function resetGmailRuns() {
  runs.clear();
}

/** For tests: the imports running now, settled. */
export async function importsSettled() {
  await Promise.all([...runs.values()].map((r) => r.importing));
}

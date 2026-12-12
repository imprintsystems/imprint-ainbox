// Every connected mailbox, over IMAP, in three parts:
// 1. First read, per folder: the last 14 days are fetched and the conversations go to the engine.
// 2. Staying current: one connection per mailbox stays open and the server tells it about new mail
//    (IDLE) on the folder that gets it (Gmail: All Mail; others: INBOX). Every 10 s that folder is
//    checked anyway, every minute all of them: new UIDs are fetched, changed flags and labels read
//    (CONDSTORE), and messages gone from a folder dropped.
// 3. Deep import in the background, on a second connection: every message of every folder, newest
//    first, text only (no attachments), resumable. Gmail allows about 2.5 GB of IMAP downloads a day,
//    so its import stays under IMPRINT_MAIL_IMPORT_KB_PER_MIN.
// Folders read: Gmail's All Mail (every message once, whatever its labels); elsewhere every folder
// except Trash, Junk and Drafts. A message in two folders is kept once (matched by Message-ID).
import type { FetchMessageObject, ImapFlow, ListResponse } from "imapflow";
import {
  countMessages,
  folders as savedFolders,
  forgetFolder,
  getAccount,
  knownUids,
  labelsOf,
  listAccounts,
  filesOf,
  locationsIn,
  markScanned,
  removeLocations,
  saveFolder,
  saveLocations,
  saveMessages,
  setLabels,
  threadMessages,
  threadOfMessageIds,
  setAttachments,
  unscannedMail,
  updateSync,
  type FolderRow,
  type MailAccount,
  type StoredMessage,
} from "@/db/gmail-db";
import { saveStore } from "@/db/persist";
import { log } from "@/db/store";
import { ingest } from "@/engine/stitcher";
import type { Loop, Person, Store } from "@/engine/types";
import { finishPull, openOrClose } from "@/integrations/pipeline";
import { classifyNew, labelTick, noteGmailRelabel } from "@/labels/labeller";
import { flushLabelWrites } from "@/labels/writer";
import { credentialsFor, threadKey } from "./accounts";
import { connect, LoginRefused } from "./imap";
import {
  attachmentsOf,
  bodyText,
  bulkReason,
  decodePart,
  folderLabels,
  fromEnvelope,
  GMAIL_CATEGORIES,
  gmailLabels,
  mailMedia,
  messageIds,
  messageKey,
  parseHeaders,
  pickTextPart,
  signalsFromThread,
  threadKeyFor,
  type BodyNode,
} from "./parse";

export const CHECK_EVERY_MS = 10_000;
const ALL_FOLDERS_EVERY_MS = 60_000;
const FOLDER_LIST_EVERY_MS = 10 * 60_000;
const LOOKBACK_DAYS = 14;
const BATCH = 100;
/** The most of a message's text part that is downloaded. */
const TEXT_BYTES = 64 * 1024;
const HEADERS = ["references", "in-reply-to", "list-unsubscribe", "list-id", "precedence", "auto-submitted"];
const IMPORT_RETRY_MS = 5 * 60_000;
const importKbPerMin = (a: MailAccount) => Number(process.env.IMPRINT_MAIL_IMPORT_KB_PER_MIN ?? (a.provider === "gmail" ? 1200 : 0));

interface Live {
  client?: ImapFlow;
  connecting?: Promise<ImapFlow>;
  /** Not before this time after a failed connect (grows with each failure). */
  retryAt: number;
  failures: number;
  checkedAt: number;
  allAt: number;
  listAt: number;
  list?: ListResponse[];
  running?: Promise<void>;
  /** The server said there is new mail: check at the next chance, without waiting 10 s. */
  dirty: boolean;
  importing?: Promise<void>;
  importRetryAt?: number;
  spent: { at: number; kb: number }[];
  stopped?: boolean;
  /** Every stored message's files are known (scanFiles). */
  scanned?: boolean;
}

const lives: Map<string, Live> = ((globalThis as unknown as { __mailLives?: Map<string, Live> }).__mailLives ??= new Map());
const liveOf = (account: string) => lives.get(account) ?? (lives.set(account, { retryAt: 0, failures: 0, checkedAt: 0, allAt: 0, listAt: 0, dirty: false, spent: [] }), lives.get(account)!);
let lastStore: Store | null = null;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Check every connected mailbox (each at most every CHECK_EVERY_MS unless forced or the server signalled new mail). */
export function syncGmail(store: Store, force = false): Promise<void> {
  lastStore = store;
  return Promise.all(listAccounts().map((a) => syncAccount(store, a.email, force))).then(() => undefined);
}

function syncAccount(store: Store, account: string, force: boolean): Promise<void> {
  const l = liveOf(account);
  const acc = getAccount(account);
  if (!acc || acc.expired) return Promise.resolve();
  if (l.running) return l.running;
  const now = Date.now();
  if (!force && !l.dirty && now - l.checkedAt < CHECK_EVERY_MS) return Promise.resolve();
  if (!force && now < l.retryAt) return Promise.resolve();
  l.dirty = false;
  const all = force || now - l.allAt >= ALL_FOLDERS_EVERY_MS;
  l.running = check(store, acc, all)
    .then(() => {
      l.failures = 0;
      if (all) l.allAt = Date.now();
      updateSync(account, { error: undefined, lastSyncAt: Date.now() });
      // New mail announced while this check ran: check again at once.
      if (l.dirty) setTimeout(() => void syncAccount(store, account, false), 0);
    })
    .catch((e: unknown) => {
      const error = e instanceof Error ? e.message : String(e);
      l.failures++;
      l.retryAt = Date.now() + Math.min(5 * 60_000, 5_000 * 2 ** Math.min(l.failures, 6));
      dropClient(l);
      if (!getAccount(account)) return;
      updateSync(account, e instanceof LoginRefused ? { expired: true, error } : { error });
      log(store, "guard_block", `Mail sync failed (${account}): ${error}`);
    })
    .finally(() => {
      l.checkedAt = Date.now();
      l.running = undefined;
      startImport(store, account);
      labelTick(store, account);
      void flushLabelWrites(store, account).catch((e: Error) => log(store, "guard_block", `Labels (${account}): ${e.message}`));
    });
  return l.running;
}

function dropClient(l: Live) {
  const c = l.client;
  l.client = undefined;
  l.list = undefined;
  if (c) c.close();
}

/** The open connection of this mailbox, connected once and kept; it tells us when new mail comes. */
async function liveClient(acc: MailAccount): Promise<ImapFlow> {
  const l = liveOf(acc.email);
  if (l.client?.usable) return l.client;
  if (l.connecting) return l.connecting;
  l.connecting = (async () => {
    const c = await connect(acc.imap, await credentialsFor(acc), acc.provider === "gmail", `live-${acc.email}`);
    c.on("exists", () => {
      l.dirty = true;
      if (lastStore) setTimeout(() => void syncAccount(lastStore!, acc.email, false), 300);
    });
    c.on("close", () => {
      if (l.client === c) {
        l.client = undefined;
        l.list = undefined;
      }
    });
    l.client = c;
    return c;
  })().finally(() => {
    l.connecting = undefined;
  });
  return l.connecting;
}

const isGmail = (c: ImapFlow) => c.capabilities.has("X-GM-EXT-1");

/** The folders read, the one watched for new mail first. Exported for tests. */
export function readable(list: ListResponse[], gmail: boolean): ListResponse[] {
  const ok = list.filter((f) => !f.flags.has("\\Noselect") && !f.flags.has("\\NonExistent"));
  if (gmail) return ok.filter((f) => f.specialUse === "\\All");
  const skip = new Set(["\\Junk", "\\Trash", "\\Drafts", "\\All", "\\Flagged"]);
  return ok.filter((f) => !skip.has(f.specialUse ?? "")).sort((a, b) => (a.specialUse === "\\Inbox" ? -1 : b.specialUse === "\\Inbox" ? 1 : a.specialUse === "\\Sent" ? -1 : b.specialUse === "\\Sent" ? 1 : a.path.localeCompare(b.path)));
}

async function folderList(c: ImapFlow, l: Live, refresh: boolean): Promise<ListResponse[]> {
  if (!l.list || refresh || Date.now() - l.listAt > FOLDER_LIST_EVERY_MS) {
    l.list = readable(await c.list(), isGmail(c));
    l.listAt = Date.now();
  }
  return l.list;
}

/** One check: new mail, changed flags and labels, deletions; then the changed conversations go to the engine. */
async function check(store: Store, acc: MailAccount, all: boolean) {
  const l = liveOf(acc.email);
  const c = await liveClient(acc);
  const gmail = isGmail(c);
  if (gmail && acc.provider !== "gmail") acc.provider = "gmail";
  // The server's news about the open folder (new or deleted mail) arrives with the next command's answer.
  await c.noop();
  const list = await folderList(c, l, all);
  if (!list.length) throw new Error("No folder to read on this server");
  const saved = new Map(savedFolders(acc.email).map((f) => [f.path, f]));
  // Folders that are gone (deleted or renamed on the server): forget where their messages were.
  if (all) for (const path of saved.keys()) if (!list.some((f) => f.path === path)) forgetFolder(acc.email, path);
  const which = all ? list : list.filter((f, i) => i === 0 || !saved.has(f.path));
  const changed = new Set<string>();
  const added: string[] = [];
  let firstRead = false;
  for (const f of which) {
    const r = await checkFolder(c, acc, f, saved.get(f.path), gmail);
    for (const t of r.threads) changed.add(t);
    added.push(...r.added);
    firstRead ||= r.first;
  }
  updateSync(acc.email, { total: savedFolders(acc.email).reduce((n, f) => n + (f.messages ?? 0), 0) });
  // Back to watching the folder that gets new mail.
  if (c.mailbox === false || c.mailbox.path !== list[0].path) await c.mailboxOpen(list[0].path, { readOnly: true });
  if (changed.size) await feedThreads(store, acc.email, [...changed], firstRead ? "read" : "new mail in");
  // Only new mail is labelled, not the first read; in the background, so the check stays quick.
  if (added.length && !firstRead) void classifyNew(store, acc.email, added).catch((e: unknown) => log(store, "guard_block", `Labels (${acc.email}): ${e instanceof Error ? e.message : String(e)}`));
}

async function checkFolder(c: ImapFlow, acc: MailAccount, f: ListResponse, row: FolderRow | undefined, gmail: boolean): Promise<{ threads: string[]; added: string[]; first: boolean }> {
  const lock = await c.getMailboxLock(f.path, { readOnly: true });
  try {
    const mb = c.mailbox;
    if (mb === false) throw new Error(`Couldn't open ${f.path}`);
    const uidValidity = String(mb.uidValidity);
    if (row && row.uidValidity !== uidValidity) {
      // Its UIDs mean other messages now: read it again from scratch.
      forgetFolder(acc.email, f.path, false);
      row = undefined;
    }
    const modseq = mb.highestModseq !== undefined ? String(mb.highestModseq) : undefined;
    const next: FolderRow = { account: acc.email, path: f.path, special: f.specialUse, uidValidity, uidNext: mb.uidNext, modseq, importLow: row?.importLow ?? mb.uidNext, importDone: row?.importDone ?? false, messages: mb.exists };
    if (!row) {
      const since = new Date(Date.now() - LOOKBACK_DAYS * 86_400_000);
      const uids = mb.exists ? ((await c.search({ since }, { uid: true })) || []) : [];
      const rows = uids.length ? await fetchAndStore(c, acc, f, uids, gmail) : [];
      saveFolder(next);
      return { threads: threadsOf(rows), added: rows.map((r) => r.id), first: true };
    }
    let rows: StoredMessage[] = [];
    // New mail: the UIDs from the last one read up. Asked every time, because on the open folder the
    // server's "new mail" news updates the count but not UIDNEXT.
    const from = row.uidNext ?? 1;
    if (mb.exists > 0) {
      const fresh = (((await c.search({ uid: `${from}:*` }, { uid: true })) || []) as number[]).filter((u) => u >= from);
      if (fresh.length) {
        rows = await fetchAndStore(c, acc, f, fresh, gmail);
        next.uidNext = Math.max(mb.uidNext, Math.max(...fresh) + 1);
      }
    }
    const threads = new Set(threadsOf(rows));
    if (modseq && row.modseq && modseq !== row.modseq) for (const t of await readChanges(c, acc, f, BigInt(row.modseq), gmail)) threads.add(t);
    // Fewer messages than we know of in this folder: some were deleted or moved out.
    const known = locationsIn(acc.email, f.path);
    if (known.length > mb.exists) {
      const now = new Set((mb.exists ? ((await c.search({ all: true }, { uid: true })) || []) : []) as number[]);
      removeLocations(acc.email, f.path, known.filter((k) => !now.has(k.uid)).map((k) => k.uid));
    }
    saveFolder(next);
    return { threads: [...threads], added: rows.map((r) => r.id), first: false };
  } finally {
    lock.release();
  }
}

const threadsOf = (rows: StoredMessage[]) => [...new Set(rows.filter((r) => !r.labels.includes("DRAFT")).map((r) => r.threadId))];

/** Flags and labels changed since `since` (CONDSTORE): the stored labels follow. */
async function readChanges(c: ImapFlow, acc: MailAccount, f: ListResponse, since: bigint, gmail: boolean): Promise<string[]> {
  const known = new Map(locationsIn(acc.email, f.path).map((k) => [k.uid, k.id]));
  const threads: string[] = [];
  for await (const m of c.fetch("1:*", { uid: true, flags: true, labels: gmail }, { uid: true, changedSince: since })) {
    const id = known.get(m.uid);
    if (!id) continue;
    const before = labelsOf(acc.email, id) ?? [];
    const keep = before.filter((x) => x.startsWith("CATEGORY_"));
    const labels = gmail ? gmailLabels(m.labels, m.flags, keep) : [...new Set([...before.filter((x) => !["UNREAD", "STARRED"].includes(x)), ...folderLabels(f.specialUse, m.flags).filter((x) => ["UNREAD", "STARRED"].includes(x))])];
    if (labels.slice().sort().join() === [...before].sort().join()) continue;
    setLabels(acc.email, id, labels);
    // The owner relabelling in Gmail: a decision for learned labels (Imprint's own writes are told apart there).
    if (gmail)
      for (const l of new Set([...labels, ...before]))
        if (l.startsWith("Label_") && labels.includes(l) !== before.includes(l)) noteGmailRelabel(acc.email, id, l, labels.includes(l));
  }
  return threads;
}

interface Meta {
  m: FetchMessageObject;
  text?: { part: string; html: boolean; encoding: string; charset: string; size: number } | null;
}

/** Fetch these messages (UIDs or a UID range) of the open folder, store them, return them. Already known UIDs are skipped. */
async function fetchAndStore(c: ImapFlow, acc: MailAccount, f: ListResponse, uids: number[] | string, gmail: boolean, onBytes?: (kb: number) => Promise<void>): Promise<StoredMessage[]> {
  const metas: Meta[] = [];
  const skip = Array.isArray(uids) ? knownUids(acc.email, f.path, uids) : new Set<number>();
  const range = Array.isArray(uids) ? uids.filter((u) => !skip.has(u)) : uids;
  if (Array.isArray(range) && !range.length) return [];
  for await (const m of c.fetch(Array.isArray(range) ? range.join(",") : range, { uid: true, envelope: true, flags: true, internalDate: true, bodyStructure: true, headers: HEADERS, emailId: gmail, threadId: gmail, labels: gmail }, { uid: true })) {
    if (Array.isArray(range) || !knownUids(acc.email, f.path, [m.uid]).size) metas.push({ m, text: pickTextPart(m.bodyStructure as BodyNode | undefined) });
  }
  const out: StoredMessage[] = [];
  for (let i = 0; i < metas.length; i += BATCH) {
    const batch = metas.slice(i, i + BATCH);
    if (onBytes) await onBytes(batch.reduce((n, x) => n + 1 + Math.min(x.text?.size ?? 0, TEXT_BYTES) / 1024, 0));
    const texts = await fetchTexts(c, batch);
    const categories = gmail ? await gmailCategories(c, batch.map((x) => x.m.uid)) : new Map<number, string[]>();
    const rows: StoredMessage[] = [];
    const uidValidity = c.mailbox === false ? "" : String(c.mailbox.uidValidity);
    for (const x of batch) rows.push(toStored(acc, f, uidValidity, x.m, texts.get(x.m.uid) ?? "", categories.get(x.m.uid) ?? [], gmail));
    // Messages already stored from another folder: keep their labels together.
    if (!gmail) for (const r of rows) r.labels = [...new Set([...(labelsOf(acc.email, r.id) ?? []), ...r.labels])];
    saveMessages(rows);
    saveLocations(acc.email, f.path, rows.map((r, k) => ({ uid: batch[k].m.uid, id: r.id })));
    out.push(...rows);
  }
  return out;
}

/** The text part of each message, fetched once per part number for the whole batch, decoded and stripped. */
async function fetchTexts(c: ImapFlow, batch: Meta[]): Promise<Map<number, string>> {
  const byPart = new Map<string, Meta[]>();
  for (const x of batch) if (x.text) byPart.set(x.text.part, [...(byPart.get(x.text.part) ?? []), x]);
  const out = new Map<number, string>();
  for (const [part, group] of byPart) {
    const want = new Map(group.map((x) => [x.m.uid, x.text!]));
    for await (const m of c.fetch(group.map((x) => x.m.uid).join(","), { uid: true, bodyParts: [{ key: part, maxLength: TEXT_BYTES }] }, { uid: true })) {
      const t = want.get(m.uid);
      const raw = m.bodyParts ? (m.bodyParts.get(part) ?? [...m.bodyParts.values()][0]) : undefined;
      if (t && raw) out.set(m.uid, bodyText(decodePart(raw, t.encoding, t.charset), t.html));
    }
  }
  return out;
}

/** Gmail's tabs aren't labels over IMAP: one search per tab among these UIDs. */
async function gmailCategories(c: ImapFlow, uids: number[]): Promise<Map<number, string[]>> {
  const out = new Map<number, string[]>();
  if (!uids.length) return out;
  for (const [label, query] of Object.entries(GMAIL_CATEGORIES)) {
    const hits = (await c.search({ uid: uids.join(","), gmraw: query }, { uid: true })) || [];
    for (const u of hits) out.set(u, [...(out.get(u) ?? []), label]);
  }
  return out;
}

/** `uidValidity` is part of a message's id only when it has no Message-ID (rare). Exported for tests. */
export function toStored(acc: MailAccount, f: ListResponse, uidValidity: string, m: FetchMessageObject, text: string, categories: string[], gmail: boolean): StoredMessage {
  const env = m.envelope ?? {};
  const headers = parseHeaders(m.headers);
  const from = fromEnvelope(env.from)[0];
  const refs = [...messageIds(headers.references), ...messageIds(headers["in-reply-to"] ?? env.inReplyTo)].filter((v, i, a) => a.indexOf(v) === i);
  const labels = gmail ? gmailLabels(m.labels, m.flags, categories) : folderLabels(f.specialUse, m.flags);
  const at = (env.date ? new Date(env.date) : m.internalDate ? new Date(m.internalDate) : new Date()).getTime();
  const id = messageKey({ gmailId: gmail ? m.emailId : undefined, messageId: env.messageId, folder: f.path, uidValidity, uid: m.uid });
  const threadId = threadKeyFor({ gmailThreadId: gmail ? m.threadId : undefined, messageId: env.messageId, refs, known: (ids) => threadOfMessageIds(acc.email, ids) });
  const isDraft = labels.includes("DRAFT");
  return {
    account: acc.email,
    id,
    threadId,
    at: Number.isFinite(at) ? at : Date.now(),
    from: from?.email ?? "",
    fromName: from?.name,
    to: fromEnvelope(env.to).map((a) => a.email),
    cc: fromEnvelope(env.cc).map((a) => a.email),
    subject: env.subject ?? "",
    labels,
    snippet: text.replace(/\s+/g, " ").slice(0, 200),
    text: isDraft ? "" : text,
    messageId: env.messageId,
    refs: refs.join(" ") || undefined,
    bulk: bulkReason(labels, headers, from?.email ?? ""),
    attachments: attachmentsOf(m.bodyStructure as BodyNode | undefined),
  };
}

/** Threads -> the engine: the last 14 days of real conversations (bulk and automatic mail skipped). Exported for tests. */
export async function feedThreads(store: Store, account: string, threadIds: string[], what: string) {
  store.owner.email ||= account;
  store.chatRoutes ??= {};
  const own = listAccounts().map((a) => a.email);
  const since = Date.now() - LOOKBACK_DAYS * 86_400_000;
  const read = threadIds
    .map((t) => signalsFromThread(t, threadMessages(account, t), own.length ? own : [account]))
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
  await finishPull(store, open, `Mail (${account}): ${what} ${threadIds.length - skipped} conversations, skipped ${skipped} bulk or automatic`);
}

function lastAt(r: ReturnType<typeof signalsFromThread>) {
  return "signals" in r ? (r.signals[r.signals.length - 1]?.occurredAt ?? 0) : 0;
}

// ---- deep import ----

function startImport(store: Store, account: string) {
  const l = liveOf(account);
  const acc = getAccount(account);
  if (l.importing || !acc || (acc.importDone && l.scanned) || acc.expired || (l.importRetryAt ?? 0) > Date.now()) return;
  // Only once the first read made the folder rows.
  if (!savedFolders(account).length) return;
  l.importing = (async () => {
    if (!acc.importDone) await importAll(store, acc);
    if (!l.scanned && !l.stopped) await scanFiles(store, acc);
  })()
    .catch((e: unknown) => {
      l.importRetryAt = Date.now() + IMPORT_RETRY_MS;
      const error = e instanceof Error ? e.message : String(e);
      if (getAccount(account)) updateSync(account, { error: `Import paused: ${error}` });
      log(store, "guard_block", `Mail import (${account}) paused: ${error}`);
    })
    .finally(() => {
      l.importing = undefined;
    });
}

/** Waits until `kb` more fit in this mailbox's import budget for the last minute (0 = no limit). */
async function budget(acc: MailAccount, kb: number) {
  const max = importKbPerMin(acc);
  if (!max) return;
  const l = liveOf(acc.email);
  for (;;) {
    const t = Date.now();
    l.spent = l.spent.filter((x) => t - x.at < 60_000);
    const used = l.spent.reduce((n, x) => n + x.kb, 0);
    if (used + kb <= max || !l.spent.length) {
      l.spent.push({ at: t, kb });
      return;
    }
    await sleep(Math.max(250, 60_000 - (t - l.spent[0].at)));
  }
}

export async function importAll(store: Store, acc: MailAccount) {
  const l = liveOf(acc.email);
  const c = await connect(acc.imap, await credentialsFor(acc), acc.provider === "gmail", `import-${acc.email}`);
  try {
    const gmail = isGmail(c);
    const list = readable(await c.list(), gmail);
    for (const f of list) {
      const row = savedFolders(acc.email).find((x) => x.path === f.path);
      if (!row || row.importDone) continue;
      const lock = await c.getMailboxLock(f.path, { readOnly: true });
      try {
        if (c.mailbox === false || String(c.mailbox.uidValidity) !== row.uidValidity) continue; // the live check reads it again first
        const low = row.importLow ?? row.uidNext ?? 1;
        const todo = low > 1 ? ((await c.search({ uid: `1:${low - 1}` }, { uid: true })) || []).sort((a, b) => b - a) : [];
        for (let i = 0; i < todo.length; i += BATCH * 2) {
          if (l.stopped || !getAccount(acc.email)) return;
          const chunk = todo.slice(i, i + BATCH * 2);
          await fetchAndStore(c, acc, f, chunk, gmail, (kb) => budget(acc, kb));
          const cur = savedFolders(acc.email).find((x) => x.path === f.path);
          if (!cur || cur.uidValidity !== row.uidValidity) return;
          saveFolder({ ...cur, importLow: chunk[chunk.length - 1] });
          updateSync(acc.email, { imported: countMessages(acc.email) });
        }
        const cur = savedFolders(acc.email).find((x) => x.path === f.path);
        if (cur) saveFolder({ ...cur, importLow: 1, importDone: true });
      } finally {
        lock.release();
      }
    }
    if (!getAccount(acc.email)) return;
    const done = savedFolders(acc.email).every((f) => f.importDone);
    updateSync(acc.email, { importDone: done, imported: countMessages(acc.email) });
    if (done) log(store, "ingest", `Mail (${acc.email}): import done, ${countMessages(acc.email)} messages`);
  } finally {
    await c.logout().catch(() => c.close());
  }
}

/**
 * Mail stored before files were kept: each message's structure (not its content, about 1 KB) is read
 * again, newest first, on its own connection, and its files are saved. Then the conversations in the
 * inbox show them. Once per mailbox; nothing to do (and no connection) when every message is known.
 */
async function scanFiles(store: Store, acc: MailAccount) {
  const l = liveOf(acc.email);
  if (!unscannedMail(acc.email, 1).length) {
    l.scanned = true;
    return;
  }
  const c = await connect(acc.imap, await credentialsFor(acc), acc.provider === "gmail", `files-${acc.email}`);
  try {
    for (;;) {
      if (l.stopped || !getAccount(acc.email)) return;
      const todo = unscannedMail(acc.email, BATCH * 5);
      if (!todo.length) break;
      const byPath = new Map<string, Map<number, string>>();
      for (const t of todo) byPath.set(t.path, (byPath.get(t.path) ?? new Map()).set(t.uid, t.id));
      for (const [path, byUid] of byPath) {
        const lock = await c.getMailboxLock(path, { readOnly: true }).catch(() => null);
        if (!lock) {
          markScanned(acc.email, [...byUid.values()]);
          continue;
        }
        try {
          for await (const m of c.fetch([...byUid.keys()].join(","), { uid: true, bodyStructure: true }, { uid: true })) {
            const id = byUid.get(m.uid);
            if (!id) continue;
            setAttachments(acc.email, id, attachmentsOf(m.bodyStructure as BodyNode | undefined));
            byUid.delete(m.uid);
          }
          // Gone from the folder since: nothing to read.
          markScanned(acc.email, [...byUid.values()]);
        } finally {
          lock.release();
        }
      }
      await budget(acc, todo.length);
      if (showMailMedia(store)) saveStore(store);
    }
  } finally {
    await c.logout().catch(() => c.close());
  }
  l.scanned = true;
  log(store, "ingest", `Mail (${acc.email}): attachments read for earlier mail`);
}

/** The inbox's emails that have files the engine store doesn't show yet: they get them. */
export function showMailMedia(store: Store): number {
  const missing = store.signals.filter((s) => s.channel === "gmail" && !s.media && s.externalId.startsWith("gmail-"));
  let n = 0;
  for (let i = 0; i < missing.length; i += 500) {
    const chunk = missing.slice(i, i + 500);
    const found = filesOf(chunk.map((s) => s.externalId.slice("gmail-".length)));
    for (const s of chunk) {
      const f = found.get(s.externalId.slice("gmail-".length));
      if (!f) continue;
      s.media = mailMedia(f.account, f.id, f.files);
      n++;
    }
  }
  return n;
}

/** Stop everything for a mailbox (disconnect). */
export async function stopAccount(account: string) {
  const l = lives.get(account);
  if (!l) return;
  l.stopped = true;
  dropClient(l);
  await l.importing?.catch(() => undefined);
  lives.delete(account);
}

/** For tests: close every connection and forget the timers (what is saved in the tables stays). */
export async function resetMailRuns() {
  for (const [a, l] of lives) {
    l.stopped = true;
    dropClient(l);
    await l.running?.catch(() => undefined);
    await l.importing?.catch(() => undefined);
    lives.delete(a);
  }
}

/** For tests: the imports and checks running now, settled. */
export async function mailSettled() {
  await Promise.all([...lives.values()].flatMap((l) => [l.running, l.importing]));
}

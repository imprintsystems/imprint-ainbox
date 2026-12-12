// Mail in real tables of backend.db (not in the engine's one JSON value): the connected mailboxes with
// their server settings and password (or Google sign-in), each mailbox's folders and how far they are
// read, where each message is (folder + UID), and every message as stripped text. The engine store
// only gets the last 14 days; older mail stays here, on disk.
// The names still say "gmail" (gmail_messages, the gmail channel): every mailbox goes through here.
import { sqlite } from "./persist";
import type { Tls } from "@/mail/autoconfig";
import { mediaLabel } from "@/engine/media";
import type { Attachment } from "@/engine/types";
import { mailMedia, type MailAttachment } from "@/mail/parse";

export interface ServerRow {
  host: string;
  port: number;
  tls: Tls;
}

export interface MailAccount {
  email: string;
  /** The name on mail sent from this account. */
  name: string;
  /** gmail: labels, threads and categories over IMAP (X-GM-EXT-1). */
  provider: "gmail" | "imap";
  /** password: the account's password or app password. google: a Google sign-in (refresh token). */
  auth: "password" | "google";
  username: string;
  /** The password, or Google's refresh token. Stored unencrypted, like the rest of the data folder. */
  secret: string;
  imap: ServerRow;
  smtp: ServerRow;
  connectedAt: number;
  /** Google sign-in: the permissions granted. */
  scopes?: string;
  lastSyncAt?: number;
  error?: string;
  /** The server refused the password or sign-in: the owner has to enter it again. */
  expired: boolean;
  importDone: boolean;
  imported: number;
  /** Messages in the folders read, for progress. */
  total?: number;
}
/** The name used before mailboxes other than Gmail. */
export type GmailAccountRow = MailAccount;

export interface StoredMessage {
  account: string;
  id: string;
  threadId: string;
  at: number;
  from: string;
  fromName?: string;
  to: string[];
  cc: string[];
  subject: string;
  labels: string[];
  snippet: string;
  text: string;
  messageId?: string;
  /** The References and In-Reply-To Message-IDs, for replies on the same thread. */
  refs?: string;
  /** Why it is not a conversation ("Mailing list", "Promotions", ...), null for real mail. */
  bulk: string | null;
  /** Its files (none: []). Undefined for mail stored before files were kept, until scanned (mail/sync.ts). */
  attachments?: MailAttachment[];
}

/** The tables need DATA_DIR; without it (unit tests of other parts) there is no mail at all. */
export const gmailDbAvailable = () => !!process.env.DATA_DIR;

let ready: object | null = null;
/** listAccounts() is asked for on every chat row of /api/state: kept in memory, dropped on every write. */
let cached: MailAccount[] | null = null;

/** The database with the mail tables created (db/labels-db.ts uses it too). */
export function gmailDb() {
  return db();
}

function db() {
  const d = sqlite();
  if (ready !== d) {
    d.exec(`
      CREATE TABLE IF NOT EXISTS mail_accounts (
        email TEXT PRIMARY KEY, name TEXT NOT NULL, provider TEXT NOT NULL, auth TEXT NOT NULL, username TEXT NOT NULL, secret TEXT NOT NULL,
        imap_host TEXT NOT NULL, imap_port INTEGER NOT NULL, imap_tls TEXT NOT NULL,
        smtp_host TEXT NOT NULL, smtp_port INTEGER NOT NULL, smtp_tls TEXT NOT NULL,
        connected_at INTEGER NOT NULL, scopes TEXT, last_sync_at INTEGER, error TEXT, expired INTEGER NOT NULL DEFAULT 0,
        import_done INTEGER NOT NULL DEFAULT 0, imported INTEGER NOT NULL DEFAULT 0, total INTEGER);
      CREATE TABLE IF NOT EXISTS mail_folders (
        account TEXT NOT NULL REFERENCES mail_accounts(email) ON DELETE CASCADE, path TEXT NOT NULL, special TEXT,
        uid_validity TEXT, uid_next INTEGER, modseq TEXT, import_low INTEGER, import_done INTEGER NOT NULL DEFAULT 0, messages INTEGER,
        PRIMARY KEY (account, path));
      CREATE TABLE IF NOT EXISTS mail_locations (
        account TEXT NOT NULL, path TEXT NOT NULL, uid INTEGER NOT NULL, id TEXT NOT NULL, PRIMARY KEY (account, path, uid));
      CREATE INDEX IF NOT EXISTS mail_locations_id ON mail_locations (account, id);
      CREATE TABLE IF NOT EXISTS gmail_messages (
        account TEXT NOT NULL, id TEXT NOT NULL, thread_id TEXT NOT NULL, at INTEGER NOT NULL,
        from_addr TEXT NOT NULL, from_name TEXT, to_addrs TEXT NOT NULL, cc_addrs TEXT NOT NULL,
        subject TEXT NOT NULL, labels TEXT NOT NULL, snippet TEXT NOT NULL, text TEXT NOT NULL,
        message_id TEXT, refs TEXT, bulk TEXT, PRIMARY KEY (account, id));
      CREATE INDEX IF NOT EXISTS gmail_messages_thread ON gmail_messages (account, thread_id);
      CREATE INDEX IF NOT EXISTS gmail_messages_at ON gmail_messages (account, at);
      CREATE INDEX IF NOT EXISTS gmail_messages_from ON gmail_messages (account, from_addr, at);
      CREATE INDEX IF NOT EXISTS gmail_messages_msgid ON gmail_messages (account, message_id);
      CREATE TABLE IF NOT EXISTS gmail_labels (account TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (account, id));
      CREATE TABLE IF NOT EXISTS gmail_embeddings (account TEXT NOT NULL, id TEXT NOT NULL, vec BLOB NOT NULL, PRIMARY KEY (account, id));
      CREATE TABLE IF NOT EXISTS label_models (
        account TEXT NOT NULL, label_id TEXT NOT NULL, weights BLOB NOT NULL, bias REAL NOT NULL,
        positives INTEGER NOT NULL, negatives INTEGER NOT NULL, loss REAL, trained_at INTEGER NOT NULL, PRIMARY KEY (account, label_id));
      CREATE TABLE IF NOT EXISTS label_auto (
        account TEXT NOT NULL, id TEXT NOT NULL, label_id TEXT NOT NULL, prob REAL NOT NULL, by TEXT NOT NULL, at INTEGER NOT NULL,
        PRIMARY KEY (account, id, label_id));
      CREATE TABLE IF NOT EXISTS label_overrides (
        account TEXT NOT NULL, id TEXT NOT NULL, label_id TEXT NOT NULL, present INTEGER NOT NULL, at INTEGER NOT NULL,
        PRIMARY KEY (account, id, label_id));
      CREATE TABLE IF NOT EXISTS label_teach (
        account TEXT NOT NULL, id TEXT NOT NULL, label_id TEXT NOT NULL, present INTEGER NOT NULL, at INTEGER NOT NULL,
        PRIMARY KEY (account, id, label_id));
      CREATE TABLE IF NOT EXISTS label_state (
        account TEXT PRIMARY KEY, corrections INTEGER NOT NULL DEFAULT 0, trained_at INTEGER, labels_at INTEGER,
        jev_day TEXT, jev_teach INTEGER NOT NULL DEFAULT 0, jev_unsure INTEGER NOT NULL DEFAULT 0, error TEXT);
      CREATE TABLE IF NOT EXISTS label_writes (
        account TEXT NOT NULL, id TEXT NOT NULL, label_id TEXT NOT NULL, present INTEGER NOT NULL,
        state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL, written_at INTEGER,
        PRIMARY KEY (account, id, label_id));
    `);
    // Added later: each message's files (JSON), NULL until known for mail stored before.
    if (!(d.prepare("PRAGMA table_info(gmail_messages)").all() as { name: string }[]).some((c) => c.name === "attachments")) d.exec("ALTER TABLE gmail_messages ADD COLUMN attachments TEXT");
    d.exec("PRAGMA foreign_keys = ON");
    ready = d;
  }
  return d;
}

type AccountSql = {
  email: string; name: string; provider: string; auth: string; username: string; secret: string;
  imap_host: string; imap_port: number; imap_tls: string; smtp_host: string; smtp_port: number; smtp_tls: string;
  connected_at: number; scopes: string | null; last_sync_at: number | null; error: string | null; expired: number;
  import_done: number; imported: number; total: number | null;
};

const toAccount = (r: AccountSql): MailAccount => ({
  email: r.email,
  name: r.name,
  provider: r.provider === "gmail" ? "gmail" : "imap",
  auth: r.auth === "google" ? "google" : "password",
  username: r.username,
  secret: r.secret,
  imap: { host: r.imap_host, port: r.imap_port, tls: r.imap_tls as Tls },
  smtp: { host: r.smtp_host, port: r.smtp_port, tls: r.smtp_tls as Tls },
  connectedAt: r.connected_at,
  scopes: r.scopes ?? undefined,
  lastSyncAt: r.last_sync_at ?? undefined,
  error: r.error ?? undefined,
  expired: !!r.expired,
  importDone: !!r.import_done,
  imported: r.imported,
  total: r.total ?? undefined,
});

export function listAccounts(): MailAccount[] {
  if (!gmailDbAvailable()) return [];
  if (cached && ready === sqlite()) return cached;
  return (cached = (db().prepare("SELECT * FROM mail_accounts ORDER BY connected_at").all() as AccountSql[]).map(toAccount));
}

export function getAccount(email: string): MailAccount | null {
  if (!gmailDbAvailable()) return null;
  return listAccounts().find((a) => a.email === email) ?? null;
}

/** Connecting an account again keeps its folders and imported mail, with the new settings and password. */
export function upsertAccount(a: Pick<MailAccount, "email" | "name" | "provider" | "auth" | "username" | "secret" | "imap" | "smtp"> & { scopes?: string; connectedAt?: number }) {
  cached = null;
  db()
    .prepare(
      `INSERT INTO mail_accounts (email, name, provider, auth, username, secret, imap_host, imap_port, imap_tls, smtp_host, smtp_port, smtp_tls, connected_at, scopes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(email) DO UPDATE SET name = excluded.name, provider = excluded.provider, auth = excluded.auth, username = excluded.username, secret = excluded.secret,
         imap_host = excluded.imap_host, imap_port = excluded.imap_port, imap_tls = excluded.imap_tls, smtp_host = excluded.smtp_host, smtp_port = excluded.smtp_port, smtp_tls = excluded.smtp_tls,
         scopes = coalesce(excluded.scopes, mail_accounts.scopes), expired = 0, error = NULL`,
    )
    .run(a.email, a.name, a.provider, a.auth, a.username, a.secret, a.imap.host, a.imap.port, a.imap.tls, a.smtp.host, a.smtp.port, a.smtp.tls, a.connectedAt ?? Date.now(), a.scopes ?? null);
}

export function removeAccount(email: string) {
  cached = null;
  const d = db();
  for (const t of ["gmail_labels", "gmail_embeddings", "label_models", "label_auto", "label_overrides", "label_teach", "label_state", "label_writes", "gmail_messages", "mail_locations", "mail_folders"]) d.prepare(`DELETE FROM ${t} WHERE account = ?`).run(email);
  d.prepare("DELETE FROM mail_accounts WHERE email = ?").run(email);
}

type SyncPatch = Partial<Pick<MailAccount, "importDone" | "imported" | "total" | "lastSyncAt" | "error" | "expired" | "secret">>;
const SYNC_COLUMNS: Record<keyof SyncPatch, string> = { importDone: "import_done", imported: "imported", total: "total", lastSyncAt: "last_sync_at", error: "error", expired: "expired", secret: "secret" };

export function updateSync(email: string, patch: SyncPatch) {
  const keys = (Object.keys(patch) as (keyof SyncPatch)[]).filter((k) => k in SYNC_COLUMNS);
  if (!keys.length) return;
  cached = null;
  const values = keys.map((k) => {
    const v = patch[k];
    return typeof v === "boolean" ? Number(v) : (v ?? null);
  });
  db().prepare(`UPDATE mail_accounts SET ${keys.map((k) => `${SYNC_COLUMNS[k]} = ?`).join(", ")} WHERE email = ?`).run(...values, email);
}

// ---- folders and where each message is

export interface FolderRow {
  account: string;
  path: string;
  special?: string;
  uidValidity?: string;
  /** The next UID to read: everything below it has been read once. */
  uidNext?: number;
  modseq?: string;
  /** Deep import: every UID from here up is imported; null before it starts. */
  importLow?: number;
  importDone: boolean;
  messages?: number;
}

type FolderSql = { account: string; path: string; special: string | null; uid_validity: string | null; uid_next: number | null; modseq: string | null; import_low: number | null; import_done: number; messages: number | null };
const toFolder = (r: FolderSql): FolderRow => ({ account: r.account, path: r.path, special: r.special ?? undefined, uidValidity: r.uid_validity ?? undefined, uidNext: r.uid_next ?? undefined, modseq: r.modseq ?? undefined, importLow: r.import_low ?? undefined, importDone: !!r.import_done, messages: r.messages ?? undefined });

export function folders(account: string): FolderRow[] {
  return (db().prepare("SELECT * FROM mail_folders WHERE account = ? ORDER BY path").all(account) as FolderSql[]).map(toFolder);
}

export function saveFolder(f: FolderRow) {
  db()
    .prepare(
      `INSERT INTO mail_folders (account, path, special, uid_validity, uid_next, modseq, import_low, import_done, messages) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(account, path) DO UPDATE SET special = excluded.special, uid_validity = excluded.uid_validity, uid_next = excluded.uid_next, modseq = excluded.modseq,
         import_low = excluded.import_low, import_done = excluded.import_done, messages = excluded.messages`,
    )
    .run(f.account, f.path, f.special ?? null, f.uidValidity ?? null, f.uidNext ?? null, f.modseq ?? null, f.importLow ?? null, Number(f.importDone), f.messages ?? null);
}

/** A folder that is gone, or whose UIDs no longer mean the same (UIDVALIDITY changed): forget where its messages were. */
export function forgetFolder(account: string, path: string, dropRow = true) {
  const d = db();
  const ids = (d.prepare("SELECT id FROM mail_locations WHERE account = ? AND path = ?").all(account, path) as { id: string }[]).map((r) => r.id);
  d.prepare("DELETE FROM mail_locations WHERE account = ? AND path = ?").run(account, path);
  if (dropRow) d.prepare("DELETE FROM mail_folders WHERE account = ? AND path = ?").run(account, path);
  dropUnplaced(account, ids);
}

export function saveLocations(account: string, path: string, rows: { uid: number; id: string }[]) {
  if (!rows.length) return;
  const put = db().prepare("INSERT OR REPLACE INTO mail_locations (account, path, uid, id) VALUES (?, ?, ?, ?)");
  for (const r of rows) put.run(account, path, r.uid, r.id);
}

/** UIDs of this folder already read. */
export function knownUids(account: string, path: string, uids: number[]): Set<number> {
  if (!uids.length) return new Set();
  const out = new Set<number>();
  for (let i = 0; i < uids.length; i += 500) {
    const part = uids.slice(i, i + 500);
    for (const r of db().prepare(`SELECT uid FROM mail_locations WHERE account = ? AND path = ? AND uid IN (${part.map(() => "?").join(",")})`).all(account, path, ...part) as { uid: number }[]) out.add(r.uid);
  }
  return out;
}

export function locationsIn(account: string, path: string): { uid: number; id: string }[] {
  return db().prepare("SELECT uid, id FROM mail_locations WHERE account = ? AND path = ?").all(account, path) as { uid: number; id: string }[];
}

export function locationsOf(account: string, id: string): { path: string; uid: number }[] {
  return db().prepare("SELECT path, uid FROM mail_locations WHERE account = ? AND id = ?").all(account, id) as { path: string; uid: number }[];
}

/** Messages removed from a folder; a message left in no folder is deleted. Returns the ids deleted. */
export function removeLocations(account: string, path: string, uids: number[]): string[] {
  const d = db();
  const ids: string[] = [];
  const get = d.prepare("SELECT id FROM mail_locations WHERE account = ? AND path = ? AND uid = ?");
  const del = d.prepare("DELETE FROM mail_locations WHERE account = ? AND path = ? AND uid = ?");
  for (const uid of uids) {
    const r = get.get(account, path, uid) as { id: string } | undefined;
    if (r) ids.push(r.id);
    del.run(account, path, uid);
  }
  return dropUnplaced(account, ids);
}

function dropUnplaced(account: string, ids: string[]): string[] {
  const d = db();
  const left = d.prepare("SELECT 1 FROM mail_locations WHERE account = ? AND id = ? LIMIT 1");
  const gone = [...new Set(ids)].filter((id) => !left.get(account, id));
  for (const id of gone) deleteMessage(account, id);
  return gone;
}

/** The thread of a stored message with one of these Message-IDs (a reply joins the thread it answers). */
export function threadOfMessageIds(account: string, messageIds: string[]): string | undefined {
  if (!messageIds.length) return undefined;
  const r = db().prepare(`SELECT thread_id FROM gmail_messages WHERE account = ? AND message_id IN (${messageIds.map(() => "?").join(",")}) LIMIT 1`).get(account, ...messageIds) as { thread_id: string } | undefined;
  return r?.thread_id;
}

export function labelsOf(account: string, id: string): string[] | undefined {
  const r = db().prepare("SELECT labels FROM gmail_messages WHERE account = ? AND id = ?").get(account, id) as { labels: string } | undefined;
  return r ? (JSON.parse(r.labels) as string[]) : undefined;
}

export function saveMessages(rows: StoredMessage[]) {
  if (!rows.length) return 0;
  const d = db();
  const put = d.prepare(`INSERT INTO gmail_messages (account, id, thread_id, at, from_addr, from_name, to_addrs, cc_addrs, subject, labels, snippet, text, message_id, refs, bulk, attachments)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account, id) DO UPDATE SET labels = excluded.labels, thread_id = excluded.thread_id, bulk = excluded.bulk, attachments = coalesce(excluded.attachments, gmail_messages.attachments)`);
  let added = 0;
  d.exec("BEGIN");
  try {
    for (const m of rows) {
      const r = put.run(m.account, m.id, m.threadId, m.at, m.from, m.fromName ?? null, JSON.stringify(m.to), JSON.stringify(m.cc), m.subject, JSON.stringify(m.labels), m.snippet, m.text, m.messageId ?? null, m.refs ?? null, m.bulk, m.attachments ? JSON.stringify(m.attachments) : null);
      added += Number(r.changes);
    }
    d.exec("COMMIT");
  } catch (e) {
    d.exec("ROLLBACK");
    throw e;
  }
  return added;
}

/** Which of these ids are already stored (the import skips them). */
export function knownIds(account: string, ids: string[]): Set<string> {
  if (!ids.length) return new Set();
  const rows = db().prepare(`SELECT id FROM gmail_messages WHERE account = ? AND id IN (${ids.map(() => "?").join(",")})`).all(account, ...ids) as { id: string }[];
  return new Set(rows.map((r) => r.id));
}

/** Tests: start every account's sync and import from scratch (accounts and passwords stay). */
export function resetSyncForTests() {
  db().exec("DELETE FROM gmail_messages; DELETE FROM mail_locations; DELETE FROM mail_folders; DELETE FROM gmail_embeddings; DELETE FROM label_models; DELETE FROM label_auto; DELETE FROM label_overrides; DELETE FROM label_teach; DELETE FROM label_state; DELETE FROM gmail_labels; UPDATE mail_accounts SET import_done = 0, imported = 0, error = NULL, expired = 0");
  cached = null;
}

export function setLabels(account: string, id: string, labels: string[]) {
  db().prepare("UPDATE gmail_messages SET labels = ? WHERE account = ? AND id = ?").run(JSON.stringify(labels), account, id);
}

export function deleteMessage(account: string, id: string) {
  db().prepare("DELETE FROM gmail_messages WHERE account = ? AND id = ?").run(account, id);
}

export function countMessages(account: string): number {
  return (db().prepare("SELECT COUNT(*) AS n FROM gmail_messages WHERE account = ?").get(account) as { n: number }).n;
}

export type MessageSql = { account: string; id: string; thread_id: string; at: number; from_addr: string; from_name: string | null; to_addrs: string; cc_addrs: string; subject: string; labels: string; snippet: string; text: string; message_id: string | null; refs: string | null; bulk: string | null; attachments?: string | null };

export const toStoredRow = (r: MessageSql): StoredMessage => ({
  account: r.account,
  id: r.id,
  threadId: r.thread_id,
  at: r.at,
  from: r.from_addr,
  fromName: r.from_name ?? undefined,
  to: JSON.parse(r.to_addrs) as string[],
  cc: JSON.parse(r.cc_addrs) as string[],
  subject: r.subject,
  labels: JSON.parse(r.labels) as string[],
  snippet: r.snippet,
  text: r.text,
  messageId: r.message_id ?? undefined,
  refs: r.refs ?? undefined,
  bulk: r.bulk,
  ...(r.attachments ? { attachments: JSON.parse(r.attachments) as MailAttachment[] } : {}),
});

/** Mail stored before files were kept, newest first, with where it is: for the scan that fills them in. */
export function unscannedMail(account: string, limit: number): { id: string; path: string; uid: number }[] {
  return db()
    .prepare(
      `SELECT m.id AS id, l.path AS path, l.uid AS uid FROM gmail_messages m JOIN mail_locations l ON l.account = m.account AND l.id = m.id
       WHERE m.account = ? AND m.attachments IS NULL GROUP BY m.id ORDER BY m.at DESC LIMIT ?`,
    )
    .all(account, limit) as { id: string; path: string; uid: number }[];
}

/** Mail stored before files were kept that is nowhere any more: nothing to scan. */
export function markScanned(account: string, ids: string[]) {
  const put = db().prepare("UPDATE gmail_messages SET attachments = '[]' WHERE account = ? AND id = ? AND attachments IS NULL");
  for (const id of ids) put.run(account, id);
}

export function setAttachments(account: string, id: string, files: MailAttachment[]) {
  db().prepare("UPDATE gmail_messages SET attachments = ? WHERE account = ? AND id = ?").run(JSON.stringify(files), account, id);
}

/** The files of these messages (by id, any account), for those that have some. */
export function filesOf(ids: string[]): Map<string, { account: string; id: string; files: MailAttachment[] }> {
  const out = new Map<string, { account: string; id: string; files: MailAttachment[] }>();
  if (!gmailDbAvailable() || !ids.length) return out;
  const rows = db().prepare(`SELECT account, id, attachments FROM gmail_messages WHERE id IN (${ids.map(() => "?").join(",")}) AND attachments IS NOT NULL AND attachments <> '[]'`).all(...ids) as { account: string; id: string; attachments: string }[];
  for (const r of rows) out.set(r.id, { account: r.account, id: r.id, files: JSON.parse(r.attachments) as MailAttachment[] });
  return out;
}

/** One stored file of a message (GET /api/media only reads files the inbox knows of). */
export function attachmentOf(account: string, id: string, part: string): MailAttachment | undefined {
  if (!gmailDbAvailable()) return undefined;
  const r = db().prepare("SELECT attachments FROM gmail_messages WHERE account = ? AND id = ?").get(account, id) as { attachments: string | null } | undefined;
  return r?.attachments ? (JSON.parse(r.attachments) as MailAttachment[]).find((a) => a.part === part) : undefined;
}

export function threadMessages(account: string, threadId: string): StoredMessage[] {
  return (db().prepare("SELECT * FROM gmail_messages WHERE account = ? AND thread_id = ? ORDER BY at").all(account, threadId) as MessageSql[]).map(toStoredRow);
}

// ---- reading the imported mail (Newsletters box, earlier mail in a conversation) ----

export interface NewsletterSender {
  account: string;
  email: string;
  name?: string;
  count: number;
  lastAt: number;
  subject: string;
  reason: string;
}

/** Bulk mail grouped by sender, most recent sender first; `before` pages on the sender's last mail. */
export function newsletterSenders(own: string[], before = Number.MAX_SAFE_INTEGER, limit = 30): NewsletterSender[] {
  if (!gmailDbAvailable() || !own.length) return [];
  const marks = own.map(() => "?").join(",");
  const rows = db()
    .prepare(
      `SELECT account, from_addr AS email, MAX(from_name) AS name, COUNT(*) AS count, MAX(at) AS lastAt
       FROM gmail_messages
       WHERE bulk IS NOT NULL AND from_addr <> '' AND account IN (${marks}) AND from_addr NOT IN (${marks})
       GROUP BY account, from_addr HAVING MAX(at) < ? ORDER BY lastAt DESC LIMIT ?`,
    )
    .all(...own, ...own, before, limit) as { account: string; email: string; name: string | null; count: number; lastAt: number }[];
  const latest = db().prepare("SELECT subject, bulk FROM gmail_messages WHERE account = ? AND from_addr = ? AND bulk IS NOT NULL ORDER BY at DESC LIMIT 1");
  return rows.map((r) => {
    const l = latest.get(r.account, r.email) as { subject: string; bulk: string };
    return { account: r.account, email: r.email, name: r.name ?? undefined, count: r.count, lastAt: r.lastAt, subject: l.subject, reason: l.bulk };
  });
}

export interface MailItem {
  id: string;
  threadId: string;
  at: number;
  subject: string;
  text: string;
  snippet: string;
  direction: "inbound" | "outbound";
  media?: Attachment[];
  /** text only names the media (no text). */
  mediaText?: boolean;
}

const toItem = (own: Set<string>) => (r: MessageSql): MailItem => {
  const media = r.attachments ? mailMedia(r.account, r.id, JSON.parse(r.attachments) as MailAttachment[]) : [];
  return {
    id: r.id,
    threadId: r.thread_id,
    at: r.at,
    subject: r.subject,
    text: r.text || r.snippet || mediaLabel(media),
    snippet: r.snippet,
    direction: own.has(r.from_addr) || (JSON.parse(r.labels) as string[]).includes("SENT") ? "outbound" : "inbound",
    ...(media.length ? { media } : {}),
    ...(media.length && !(r.text || r.snippet) ? { mediaText: true } : {}),
  };
};

/** One sender's bulk mail in one account, newest first. */
export function senderMail(account: string, from: string, before = Number.MAX_SAFE_INTEGER, limit = 30): MailItem[] {
  if (!gmailDbAvailable()) return [];
  const rows = db().prepare("SELECT * FROM gmail_messages WHERE account = ? AND from_addr = ? AND bulk IS NOT NULL AND at < ? ORDER BY at DESC LIMIT ?").all(account, from, before, limit) as MessageSql[];
  return rows.map(toItem(new Set([account])));
}

/**
 * The conversation with these addresses in one account before `before`, newest first: mail from them,
 * or to or CC them (exact addresses), without bulk mail and drafts.
 */
export function earlierMail(account: string, addresses: string[], own: string[], before: number, limit = 30): MailItem[] {
  if (!gmailDbAvailable() || !addresses.length) return [];
  const marks = addresses.map(() => "?").join(",");
  const rows = db()
    .prepare(
      `SELECT * FROM gmail_messages m
       WHERE account = ? AND at < ? AND bulk IS NULL AND labels NOT LIKE '%"DRAFT"%'
         AND (from_addr IN (${marks})
              OR EXISTS (SELECT 1 FROM json_each(m.to_addrs) WHERE value IN (${marks}))
              OR EXISTS (SELECT 1 FROM json_each(m.cc_addrs) WHERE value IN (${marks})))
       ORDER BY at DESC LIMIT ?`,
    )
    .all(account, before, ...addresses, ...addresses, ...addresses, limit) as MessageSql[];
  return rows.map(toItem(new Set(own)));
}

/** For tests: every stored message of one account. */
export function messagesInAccountForTests(account: string): StoredMessage[] {
  return (db().prepare("SELECT * FROM gmail_messages WHERE account = ? ORDER BY at").all(account) as MessageSql[]).map(toStoredRow);
}

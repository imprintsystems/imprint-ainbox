// Gmail in real tables of backend.db (not in the engine's one JSON value): the connected accounts
// with their refresh tokens, each account's sync position, and every imported message as stripped
// text. The engine store only gets the last 14 days; older mail stays here, on disk.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { gmailTokenPath, sqlite } from "./persist";

export interface GmailAccountRow {
  email: string;
  refreshToken: string;
  connectedAt: number;
  /** Gmail's change checkpoint: history.list starts here. */
  historyId?: string;
  /** Deep import: next messages.list page (newest first); "" once done. */
  importPage?: string;
  importDone: boolean;
  imported: number;
  /** messagesTotal from Gmail's profile, for progress. */
  total?: number;
  lastSyncAt?: number;
  error?: string;
  expired: boolean;
  /** Permissions Google granted at the last connect (space-separated). Older rows: unknown. */
  scopes?: string;
}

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
  /** Why it is not a conversation ("Mailing list", "Promotions", ...), null for real mail. */
  bulk: string | null;
}

/** The tables need DATA_DIR; without it (unit tests of other parts) there is no Gmail at all. */
export const gmailDbAvailable = () => !!process.env.DATA_DIR;

let ready: object | null = null;
/** listAccounts() is asked for on every chat row of /api/state: kept in memory, dropped on every write. */
let cached: GmailAccountRow[] | null = null;

/** The database with the Gmail tables created (db/labels-db.ts uses it too). */
export function gmailDb() {
  return db();
}

function db() {
  const d = sqlite();
  if (ready !== d) {
    d.exec(`
      CREATE TABLE IF NOT EXISTS gmail_accounts (
        email TEXT PRIMARY KEY, refresh_token TEXT NOT NULL, connected_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS gmail_sync (
        account TEXT PRIMARY KEY REFERENCES gmail_accounts(email) ON DELETE CASCADE,
        history_id TEXT, import_page TEXT, import_done INTEGER NOT NULL DEFAULT 0, imported INTEGER NOT NULL DEFAULT 0,
        total INTEGER, last_sync_at INTEGER, error TEXT, expired INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS gmail_messages (
        account TEXT NOT NULL, id TEXT NOT NULL, thread_id TEXT NOT NULL, at INTEGER NOT NULL,
        from_addr TEXT NOT NULL, from_name TEXT, to_addrs TEXT NOT NULL, cc_addrs TEXT NOT NULL,
        subject TEXT NOT NULL, labels TEXT NOT NULL, snippet TEXT NOT NULL, text TEXT NOT NULL,
        message_id TEXT, bulk TEXT, PRIMARY KEY (account, id));
      CREATE INDEX IF NOT EXISTS gmail_messages_thread ON gmail_messages (account, thread_id);
      CREATE INDEX IF NOT EXISTS gmail_messages_at ON gmail_messages (account, at);
      CREATE INDEX IF NOT EXISTS gmail_messages_from ON gmail_messages (account, from_addr, at);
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
    if (!(d.prepare("PRAGMA table_info(gmail_accounts)").all() as { name: string }[]).some((c) => c.name === "scopes")) d.exec("ALTER TABLE gmail_accounts ADD COLUMN scopes TEXT");
    d.exec("PRAGMA foreign_keys = ON");
    ready = d;
    migrateTokenFile();
  }
  return d;
}

/** The single-account gmail.json of before becomes the first row, then the file is removed. */
export function migrateTokenFile() {
  const file = gmailTokenPath();
  if (!existsSync(file)) return;
  try {
    const old = JSON.parse(readFileSync(file, "utf8")) as { refreshToken?: string; email?: string; connectedAt?: number };
    if (old.refreshToken && old.email) upsertAccount(old.email, old.refreshToken, old.connectedAt ?? Date.now());
    rmSync(file, { force: true });
  } catch {
    // Unreadable: leave it; the person connects again.
  }
}

type AccountSql = { email: string; refresh_token: string; connected_at: number; scopes: string | null; history_id: string | null; import_page: string | null; import_done: number | null; imported: number | null; total: number | null; last_sync_at: number | null; error: string | null; expired: number | null };

const toAccount = (r: AccountSql): GmailAccountRow => ({
  email: r.email,
  refreshToken: r.refresh_token,
  connectedAt: r.connected_at,
  historyId: r.history_id ?? undefined,
  importPage: r.import_page ?? undefined,
  importDone: !!r.import_done,
  imported: r.imported ?? 0,
  total: r.total ?? undefined,
  lastSyncAt: r.last_sync_at ?? undefined,
  error: r.error ?? undefined,
  expired: !!r.expired,
  scopes: r.scopes ?? undefined,
});

export function listAccounts(): GmailAccountRow[] {
  if (!gmailDbAvailable()) return [];
  if (cached && ready === sqlite()) return cached;
  return (cached = (db().prepare("SELECT a.*, s.* FROM gmail_accounts a LEFT JOIN gmail_sync s ON s.account = a.email ORDER BY a.connected_at").all() as AccountSql[]).map(toAccount));
}

export function getAccount(email: string): GmailAccountRow | null {
  if (!gmailDbAvailable()) return null;
  const hit = cached && ready === sqlite() ? cached.find((a) => a.email === email) : undefined;
  if (hit) return hit;
  const r = db().prepare("SELECT a.*, s.* FROM gmail_accounts a LEFT JOIN gmail_sync s ON s.account = a.email WHERE a.email = ?").get(email) as AccountSql | undefined;
  return r ? toAccount(r) : null;
}

/** Connecting an account again keeps its sync position and imported mail, with the new token. */
export function upsertAccount(email: string, refreshToken: string, connectedAt = Date.now(), scopes?: string) {
  cached = null;
  const d = db();
  d.prepare("INSERT INTO gmail_accounts (email, refresh_token, connected_at, scopes) VALUES (?, ?, ?, ?) ON CONFLICT(email) DO UPDATE SET refresh_token = excluded.refresh_token, scopes = coalesce(excluded.scopes, gmail_accounts.scopes)").run(email, refreshToken, connectedAt, scopes ?? null);
  d.prepare("INSERT INTO gmail_sync (account) VALUES (?) ON CONFLICT(account) DO UPDATE SET expired = 0, error = NULL").run(email);
}

export function removeAccount(email: string) {
  cached = null;
  const d = db();
  for (const t of ["gmail_labels", "gmail_embeddings", "label_models", "label_auto", "label_overrides", "label_teach", "label_state", "label_writes"]) d.prepare(`DELETE FROM ${t} WHERE account = ?`).run(email);
  d.prepare("DELETE FROM gmail_messages WHERE account = ?").run(email);
  d.prepare("DELETE FROM gmail_sync WHERE account = ?").run(email);
  d.prepare("DELETE FROM gmail_accounts WHERE email = ?").run(email);
}

type SyncPatch = Partial<Pick<GmailAccountRow, "historyId" | "importPage" | "importDone" | "imported" | "total" | "lastSyncAt" | "error" | "expired">>;
const SYNC_COLUMNS: Record<keyof SyncPatch, string> = { historyId: "history_id", importPage: "import_page", importDone: "import_done", imported: "imported", total: "total", lastSyncAt: "last_sync_at", error: "error", expired: "expired" };

export function updateSync(email: string, patch: SyncPatch) {
  const keys = (Object.keys(patch) as (keyof SyncPatch)[]).filter((k) => k in SYNC_COLUMNS);
  if (!keys.length) return;
  cached = null;
  const values = keys.map((k) => {
    const v = patch[k];
    return typeof v === "boolean" ? Number(v) : (v ?? null);
  });
  db().prepare(`UPDATE gmail_sync SET ${keys.map((k) => `${SYNC_COLUMNS[k]} = ?`).join(", ")} WHERE account = ?`).run(...values, email);
}

export function saveMessages(rows: StoredMessage[]) {
  if (!rows.length) return 0;
  const d = db();
  const put = d.prepare(`INSERT INTO gmail_messages (account, id, thread_id, at, from_addr, from_name, to_addrs, cc_addrs, subject, labels, snippet, text, message_id, bulk)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account, id) DO UPDATE SET labels = excluded.labels, thread_id = excluded.thread_id`);
  let added = 0;
  d.exec("BEGIN");
  try {
    for (const m of rows) {
      const r = put.run(m.account, m.id, m.threadId, m.at, m.from, m.fromName ?? null, JSON.stringify(m.to), JSON.stringify(m.cc), m.subject, JSON.stringify(m.labels), m.snippet, m.text, m.messageId ?? null, m.bulk);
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

/** Tests: start every account's sync and import from scratch (accounts and tokens stay). */
export function resetSyncForTests() {
  db().exec("DELETE FROM gmail_messages; DELETE FROM gmail_embeddings; DELETE FROM label_models; DELETE FROM label_auto; DELETE FROM label_overrides; DELETE FROM label_teach; DELETE FROM label_state; DELETE FROM gmail_labels; UPDATE gmail_sync SET history_id = NULL, import_page = NULL, import_done = 0, imported = 0, error = NULL, expired = 0");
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

export type MessageSql = { account: string; id: string; thread_id: string; at: number; from_addr: string; from_name: string | null; to_addrs: string; cc_addrs: string; subject: string; labels: string; snippet: string; text: string; message_id: string | null; bulk: string | null };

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
  bulk: r.bulk,
});

export function threadMessages(account: string, threadId: string): StoredMessage[] {
  return (db().prepare("SELECT * FROM gmail_messages WHERE account = ? AND thread_id = ? ORDER BY at").all(account, threadId) as MessageSql[]).map((r) => ({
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
    bulk: r.bulk,
  }));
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
}

const toItem = (own: Set<string>) => (r: MessageSql): MailItem => ({
  id: r.id,
  threadId: r.thread_id,
  at: r.at,
  subject: r.subject,
  text: r.text || r.snippet,
  snippet: r.snippet,
  direction: own.has(r.from_addr) || (JSON.parse(r.labels) as string[]).includes("SENT") ? "outbound" : "inbound",
});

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

// The engine's state, saved to SQLite in DATA_DIR (was state.json in imprint-inbox).
// The whole Store is still one JSON value: a normalized schema is in KNOWN_ISSUES.md.
// Gmail accounts, their sync state and every imported message are real tables (db/gmail-db.ts);
// the Slack sign-in stays a 0600 file next to the database.
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { plainText } from "@/engine/text";
import type { Store } from "@/engine/types";
import { setStoreLoader } from "./store";

export function dataDir(): string {
  const dir = process.env.DATA_DIR;
  if (!dir) throw new Error("DATA_DIR is not set");
  return dir;
}

export function dbPath(): string {
  return join(dataDir(), "backend.db");
}

/** Where the single Gmail sign-in lived before several accounts: read once and migrated (gmail-db.ts). */
export function gmailTokenPath(): string {
  return join(dataDir(), "gmail.json");
}

/** Off in tests (no DATA_DIR) and with IMPRINT_PERSIST=false. */
export function persistEnabled(): boolean {
  return process.env.IMPRINT_PERSIST !== "false" && !!process.env.DATA_DIR;
}

const g = globalThis as unknown as { __imprintDb?: DatabaseSync; __imprintSaveTimer?: ReturnType<typeof setTimeout> };

export function sqlite(): DatabaseSync {
  if (!g.__imprintDb) {
    mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(dbPath());
    chmodSync(dbPath(), 0o600);
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)");
    g.__imprintDb = db;
  }
  return g.__imprintDb;
}

export function kvGet<T>(key: string): T | null {
  if (!persistEnabled()) return null;
  const row = sqlite().prepare("SELECT value FROM kv WHERE key = ?").get(key) as { value: string } | undefined;
  return row ? (JSON.parse(row.value) as T) : null;
}

export function kvSet(key: string, value: unknown) {
  if (!persistEnabled()) return;
  sqlite().prepare("INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").run(key, JSON.stringify(value), Date.now());
}

export function loadStore(): Store | null {
  try {
    const parsed = kvGet<{ version?: number; store?: Store }>("store");
    if (!parsed || parsed.version !== 1 || !parsed.store?.people) return null;
    for (const s of parsed.store.signals) s.rawText = plainText(s.rawText);
    return parsed.store;
  } catch {
    return null;
  }
}

export function saveStoreNow(store: Store) {
  kvSet("store", { version: 1, savedAt: Date.now(), store: { ...store, debug: store.debug.slice(0, 100) } });
}

export function saveStore(store: Store) {
  if (!persistEnabled()) return;
  if (g.__imprintSaveTimer) clearTimeout(g.__imprintSaveTimer);
  g.__imprintSaveTimer = setTimeout(() => {
    g.__imprintSaveTimer = undefined;
    try {
      saveStoreNow(store);
    } catch (err) {
      console.warn(`Imprint: could not save state: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, 500);
}

/** Write a pending save at once (shutdown). */
export function flushStore(store: Store) {
  if (!g.__imprintSaveTimer) return;
  clearTimeout(g.__imprintSaveTimer);
  g.__imprintSaveTimer = undefined;
  saveStoreNow(store);
}

setStoreLoader(() => (persistEnabled() ? loadStore() : null));

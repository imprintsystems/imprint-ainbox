// The one person who owns this inbox: a login and password (admin/admin until the first sign-in
// changes them), browser sessions, and access keys for their own tools (Claude Code, Codex) over MCP.
// Only hashes are stored: scrypt for the password, SHA-256 for session tokens and keys.
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export const DEFAULT_LOGIN = "admin";
export const DEFAULT_PASSWORD = "admin";
const SESSION_DAYS = 30;
const MAX_KEYS = 10;
export const WRONG_CURRENT = "The current password is wrong";

export interface Me {
  login: string;
  /** Still admin/admin: nothing but changing them is allowed. */
  mustChange: boolean;
}

export interface AccessKey {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
}

const token = (bytes = 32) => randomBytes(bytes).toString("base64url");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

function passwordMatches(password: string, stored: string): boolean {
  const [kind, salt, hash] = stored.split("$");
  if (kind !== "scrypt" || !salt || !hash) return false;
  const want = Buffer.from(hash, "base64url");
  const got = scryptSync(password, Buffer.from(salt, "base64url"), want.length, { N: 16384, r: 8, p: 1 });
  return timingSafeEqual(got, want);
}

/** What a new login and password must look like; null when fine. */
export function credentialProblem(login: string, password: string): string | null {
  if (!/^[A-Za-z0-9._@-]{1,64}$/.test(login)) return "Use 1 to 64 letters, digits or . _ @ - for the login";
  if (password.length < 10) return "Use at least 10 characters for the password";
  if (password.length > 200) return "That password is too long";
  if (password.toLowerCase() === login.toLowerCase() || password === DEFAULT_PASSWORD) return "Pick a password that isn't the login or admin";
  return null;
}

export class OwnerAuth {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS owner_login (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        login TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        must_change INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS owner_sessions (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS access_keys (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        key_hash TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER,
        revoked_at INTEGER
      );
    `);
    const exists = db.prepare("SELECT 1 FROM owner_login WHERE id = 1").get();
    if (!exists) db.prepare("INSERT INTO owner_login (id, login, password_hash, must_change, updated_at) VALUES (1, ?, ?, 1, ?)").run(DEFAULT_LOGIN, hashPassword(DEFAULT_PASSWORD), Date.now());
  }

  private row() {
    return this.db.prepare("SELECT login, password_hash, must_change FROM owner_login WHERE id = 1").get() as { login: string; password_hash: string; must_change: number };
  }

  me(): Me {
    const r = this.row();
    return { login: r.login, mustChange: !!r.must_change };
  }

  /** A new session token when the login and password are right. */
  signIn(login: string, password: string): string | null {
    const r = this.row();
    // Always run scrypt, so a wrong login takes as long as a wrong password.
    const ok = passwordMatches(password, r.password_hash);
    if (!ok || login !== r.login) return null;
    const session = token();
    this.db.prepare("DELETE FROM owner_sessions WHERE expires_at < ?").run(Date.now());
    this.db.prepare("INSERT INTO owner_sessions (token_hash, expires_at, created_at) VALUES (?, ?, ?)").run(sha(session), Date.now() + SESSION_DAYS * 86_400_000, Date.now());
    return session;
  }

  sessionValid(session: string | undefined): boolean {
    if (!session) return false;
    return !!this.db.prepare("SELECT 1 FROM owner_sessions WHERE token_hash = ? AND expires_at > ?").get(sha(session), Date.now());
  }

  signOut(session: string | undefined) {
    if (session) this.db.prepare("DELETE FROM owner_sessions WHERE token_hash = ?").run(sha(session));
  }

  /**
   * New login and password, checked against the current password. Ends every other session.
   */
  change(current: string, login: string, password: string, keep: string | undefined): { error: string } | { ok: true } {
    const r = this.row();
    if (!passwordMatches(current, r.password_hash)) return { error: WRONG_CURRENT };
    const problem = credentialProblem(login, password);
    if (problem) return { error: problem };
    this.db.prepare("UPDATE owner_login SET login = ?, password_hash = ?, must_change = 0, updated_at = ? WHERE id = 1").run(login, hashPassword(password), Date.now());
    this.db.prepare("DELETE FROM owner_sessions WHERE token_hash != ?").run(keep ? sha(keep) : "");
    return { ok: true };
  }

  // ---- access keys (Authorization: Bearer imp_...), shown once

  listKeys(): AccessKey[] {
    return (this.db.prepare("SELECT id, name, created_at, last_used_at FROM access_keys WHERE revoked_at IS NULL ORDER BY created_at").all() as { id: string; name: string; created_at: number; last_used_at: number | null }[]).map((k) => ({ id: k.id, name: k.name, createdAt: k.created_at, lastUsedAt: k.last_used_at }));
  }

  createKey(name: string): { id: string; name: string; key: string } | { error: string } {
    if (this.listKeys().length >= MAX_KEYS) return { error: `Turn off an old key first (${MAX_KEYS} at most)` };
    const id = `key_${token(6)}`;
    const key = `imp_${token()}`;
    const clean = name.trim().slice(0, 60) || "Access key";
    this.db.prepare("INSERT INTO access_keys (id, name, key_hash, created_at) VALUES (?, ?, ?, ?)").run(id, clean, sha(key), Date.now());
    return { id, name: clean, key };
  }

  revokeKey(id: string) {
    this.db.prepare("UPDATE access_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(Date.now(), id);
  }

  keyValid(key: string | undefined): boolean {
    if (!key?.startsWith("imp_")) return false;
    const r = this.db.prepare("SELECT id FROM access_keys WHERE key_hash = ? AND revoked_at IS NULL").get(sha(key)) as { id: string } | undefined;
    if (!r) return false;
    this.db.prepare("UPDATE access_keys SET last_used_at = ? WHERE id = ?").run(Date.now(), r.id);
    return true;
  }
}

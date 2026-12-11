// One first-time WhatsApp import at a time on the machine (measured peak 2.2 GiB, ~18 min).
// The lock is a file in LOCKS_DIR (boot puts it in the data folder). One inbox per machine now, but the desktop app may run next to a server.
import { closeSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";

export const STALE_MS = 45 * 60_000;

export type LockState = { held: true } | { held: false; by: string; since: number };

const file = (dir: string) => join(dir, "import.lock");

export function tryLock(dir: string | null, inbox: string, now = Date.now()): LockState {
  if (!dir) return { held: true };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file(dir), "wx", 0o644);
      writeSync(fd, JSON.stringify({ inbox, at: now }));
      closeSync(fd);
      return { held: true };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const cur = read(dir);
      if (cur?.inbox === inbox) return { held: true };
      if (!cur || now - cur.at > STALE_MS) {
        try {
          unlinkSync(file(dir));
        } catch {
          /* someone else removed it */
        }
        continue;
      }
      return { held: false, by: cur.inbox, since: cur.at };
    }
  }
  return { held: false, by: "unknown", since: now };
}

export function unlock(dir: string | null, inbox: string) {
  if (!dir) return;
  if (read(dir)?.inbox !== inbox) return;
  try {
    unlinkSync(file(dir));
  } catch {
    /* already gone */
  }
}

function read(dir: string): { inbox: string; at: number } | null {
  try {
    return JSON.parse(readFileSync(file(dir), "utf8")) as { inbox: string; at: number };
  } catch {
    return null;
  }
}

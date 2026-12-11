// Names the owner saved in their phone contacts (contact-names.json, written by boot into this
// backend's folder every 10 minutes; see boot/src/names.ts). They win over the names the
// bridge shows (often a phone number or the name a person set for themselves).
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { dataDir, persistEnabled } from "@/db/persist";

let cache: { mtime: number; names: Record<string, string> } = { mtime: -1, names: {} };

export function savedNames(): Record<string, string> {
  if (!persistEnabled()) return cache.names;
  const file = join(dataDir(), "contact-names.json");
  try {
    const m = statSync(file).mtimeMs;
    if (m !== cache.mtime) cache = { mtime: m, names: (JSON.parse(readFileSync(file, "utf8")) as { names: Record<string, string> }).names ?? {} };
  } catch {
    /* not exported yet */
  }
  return cache.names;
}

/** For tests. */
export function setSavedNames(names: Record<string, string>) {
  cache = { mtime: Number.MAX_SAFE_INTEGER, names };
}

/** The saved name for any of these keys ("+4179…", "whatsapp-lid-…"). */
export function savedNameOf(keys: string[]): string | undefined {
  const names = savedNames();
  for (const k of keys) if (names[k]) return names[k];
  return undefined;
}

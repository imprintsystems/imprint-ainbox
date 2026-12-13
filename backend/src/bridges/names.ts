// Names the owner saved in their phone contacts (contact-names.json, written by boot into this
// backend's folder every 10 minutes; see boot/src/names.ts). They win over the names the
// bridge shows (often a phone number or the name a person set for themselves). The same file has those
// names people set for themselves ("aliases", WhatsApp's push names): shown "~Alias" by a bare number.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { dataDir, persistEnabled } from "@/db/persist";

let cache: { mtime: number; names: Record<string, string>; aliases: Record<string, string> } = { mtime: -1, names: {}, aliases: {} };

function read() {
  if (!persistEnabled()) return cache;
  const file = join(dataDir(), "contact-names.json");
  try {
    const m = statSync(file).mtimeMs;
    if (m !== cache.mtime) {
      const f = JSON.parse(readFileSync(file, "utf8")) as { names?: Record<string, string>; aliases?: Record<string, string> };
      cache = { mtime: m, names: f.names ?? {}, aliases: f.aliases ?? {} };
    }
  } catch {
    /* not exported yet */
  }
  return cache;
}

export function savedNames(): Record<string, string> {
  return read().names;
}

/** For tests. */
export function setSavedNames(names: Record<string, string>, aliases: Record<string, string> = {}) {
  cache = { mtime: Number.MAX_SAFE_INTEGER, names, aliases };
}

/** The name the person set for themselves, for any of these keys ("+4179…", "whatsapp-lid-…"). */
export function aliasOf(keys: string[]): string | undefined {
  const aliases = read().aliases;
  for (const k of keys) if (aliases[k]) return aliases[k];
  return undefined;
}

/** The saved name for any of these keys ("+4179…", "whatsapp-lid-…"). */
export function savedNameOf(keys: string[]): string | undefined {
  const names = savedNames();
  for (const k of keys) if (names[k]) return names[k];
  return undefined;
}

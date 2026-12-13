// The names the owner saved in their phone contacts, for the backend, and the names people set for
// themselves (WhatsApp's "push name", shown "~Name" by a number that isn't in the owner's contacts).
// mautrix-whatsapp keeps them in its contact store keyed by phone number, but chats now use hidden-number
// ("lid") ids, and the bridge does not apply the saved name to those (seen on a real account: 111 of 182
// named contacts showed as numbers). Boot reads only the names and the phone<->lid map and writes them to
// a small file in the backend's own folder every 10 minutes (with the push names, the same way); the
// backend never opens the bridge database
// (it also holds the WhatsApp session keys).
import { chmodSync, existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { paths, type Layout } from "./layout.ts";

export interface ContactNames {
  at: number;
  /** "+41790000000" and "whatsapp-lid-123" -> the name saved in the owner's contacts. */
  names: Record<string, string>;
  /** The same keys -> the name the person set for themselves (WhatsApp's push name, or their business's name). */
  aliases?: Record<string, string>;
}

export function readContactNames(bridgeDb: string): ContactNames {
  const db = new DatabaseSync(bridgeDb, { readOnly: true });
  try {
    const names: Record<string, string> = {};
    const aliases: Record<string, string> = {};
    const lidOf = db.prepare("SELECT lid FROM whatsmeow_lid_map WHERE pn = ?");
    const pnOf = db.prepare("SELECT pn FROM whatsmeow_lid_map WHERE lid = ?");
    const rows = db.prepare("SELECT their_jid, full_name, first_name FROM whatsmeow_contacts WHERE coalesce(full_name, '') != '' OR coalesce(first_name, '') != ''").all() as { their_jid: string; full_name: string | null; first_name: string | null }[];
    for (const r of rows) {
      const name = (r.full_name || r.first_name || "").trim();
      const [user, server] = r.their_jid.split("@");
      if (!name || !user) continue;
      if (server === "lid") names[`whatsapp-lid-${user}`] = name;
      else if (server === "s.whatsapp.net") {
        names[`+${user}`] = name;
        const lid = (lidOf.get(user) as { lid: string } | undefined)?.lid;
        if (lid) names[`whatsapp-lid-${lid}`] = name;
      }
    }
    const pushed = db.prepare("SELECT their_jid, push_name, business_name FROM whatsmeow_contacts WHERE coalesce(push_name, '') != '' OR coalesce(business_name, '') != ''").all() as { their_jid: string; push_name: string | null; business_name: string | null }[];
    for (const r of pushed) {
      const alias = (r.push_name || r.business_name || "").trim();
      const [user, server] = r.their_jid.split("@");
      if (!alias || !user) continue;
      // Both keys of the person: a chat may know them by either.
      if (server === "lid") {
        aliases[`whatsapp-lid-${user}`] ??= alias;
        const pn = (pnOf.get(user) as { pn: string } | undefined)?.pn;
        if (pn) aliases[`+${pn}`] ??= alias;
      } else if (server === "s.whatsapp.net") {
        aliases[`+${user}`] ??= alias;
        const lid = (lidOf.get(user) as { lid: string } | undefined)?.lid;
        if (lid) aliases[`whatsapp-lid-${lid}`] ??= alias;
      }
    }
    return { at: Date.now(), names, aliases };
  } finally {
    db.close();
  }
}

/** Write contact-names.json into the backend's folder (0600). Returns how many names (0 before WhatsApp is connected). */
export function exportContactNames(l: Layout): number {
  const p = paths(l);
  const db = join(p.bridge("whatsapp"), "bridge.db");
  if (!existsSync(db)) return 0;
  const out = readContactNames(db);
  const file = join(p.backend, "contact-names.json");
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(out), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
  return Object.keys(out.names).length;
}

// Who the owner is on WhatsApp, as the bridge's ghosts name them. WhatsApp now gives everyone a hidden
// id (LID), the owner too: the owner's own ghost is @whatsapp_lid-<n>, not their phone number, and the
// bridge's API doesn't say which <n>. The bridge's database does (whatsmeow_device.lid), in the same
// data folder: read once, read-only, only that column. Without it (another layout, not connected yet),
// matrix/rooms.ts falls back to finding the ghost that is in most one-to-one chats.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

let known: string | undefined;

/** The owner's WhatsApp LID digits ("63063055167606"), or undefined when not known (yet). */
export function ownWhatsAppLid(dir = process.env.INBOX_DIR): string | undefined {
  if (known || !dir) return known;
  const file = join(dir, "whatsapp", "bridge.db");
  if (!existsSync(file)) return undefined;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const row = db.prepare("SELECT lid FROM whatsmeow_device WHERE lid IS NOT NULL AND lid <> '' LIMIT 1").get() as { lid?: string } | undefined;
    // "63063055167606:12@lid": the user, without the device number.
    const m = row?.lid?.match(/^(\d+)(?::\d+)?@lid$/);
    known = m?.[1];
  } catch {
    // Not there yet (no login), or a bridge that keeps it elsewhere.
  } finally {
    db?.close();
  }
  return known;
}

/** For tests. */
export function forgetOwnLid() {
  known = undefined;
}

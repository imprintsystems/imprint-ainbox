import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { forgetOwnLid, ownWhatsAppLid } from "./own";

const dirs: string[] = [];
afterEach(() => {
  forgetOwnLid();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function inbox(lid: string | null) {
  const dir = mkdtempSync(join(tmpdir(), "own-lid-"));
  dirs.push(dir);
  mkdirSync(join(dir, "whatsapp"));
  const db = new DatabaseSync(join(dir, "whatsapp", "bridge.db"));
  db.exec("CREATE TABLE whatsmeow_device (jid TEXT PRIMARY KEY, lid TEXT, noise_key BLOB)");
  if (lid !== null) db.prepare("INSERT INTO whatsmeow_device (jid, lid) VALUES (?, ?)").run("41790000000:12@s.whatsapp.net", lid);
  db.close();
  return dir;
}

describe("the owner's WhatsApp LID, from the bridge's database", () => {
  it("reads the user part of the device's LID", () => {
    expect(ownWhatsAppLid(inbox("63063055167606:12@lid"))).toBe("63063055167606");
  });

  it("nothing before WhatsApp is connected, or without the bridge's database", () => {
    expect(ownWhatsAppLid(inbox(null))).toBeUndefined();
    expect(ownWhatsAppLid(mkdtempSync(join(tmpdir(), "own-lid-none-")))).toBeUndefined();
    expect(ownWhatsAppLid(undefined)).toBeUndefined();
  });
});

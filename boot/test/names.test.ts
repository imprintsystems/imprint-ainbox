import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { readContactNames } from "../src/names.ts";

describe("contact names from the bridge's contact store", () => {
  it("maps saved names to phone and hidden-number keys, and takes nothing else", () => {
    const file = join(mkdtempSync(join(tmpdir(), "names-")), "bridge.db");
    const db = new DatabaseSync(file);
    db.exec(`CREATE TABLE whatsmeow_contacts (our_jid TEXT, their_jid TEXT, first_name TEXT, full_name TEXT, push_name TEXT, business_name TEXT, redacted_phone TEXT);
      CREATE TABLE whatsmeow_lid_map (lid TEXT, pn TEXT);
      CREATE TABLE whatsmeow_device (jid TEXT, noise_key BLOB);
      INSERT INTO whatsmeow_contacts VALUES ('me', '41790000001@s.whatsapp.net', NULL, 'Erik Lund', 'E.', NULL, NULL);
      INSERT INTO whatsmeow_contacts VALUES ('me', '41790000002@s.whatsapp.net', 'Lea', NULL, 'lea', NULL, NULL);
      INSERT INTO whatsmeow_contacts VALUES ('me', '999@lid', NULL, 'Hidden Friend', NULL, NULL, NULL);
      INSERT INTO whatsmeow_contacts VALUES ('me', '41790000003@s.whatsapp.net', NULL, NULL, 'only push', NULL, NULL);
      INSERT INTO whatsmeow_contacts VALUES ('me', '555@lid', NULL, NULL, 'Hidden Pusher', NULL, NULL);
      INSERT INTO whatsmeow_contacts VALUES ('me', '41790000004@s.whatsapp.net', NULL, NULL, NULL, 'Bakery Ltd', NULL);
      INSERT INTO whatsmeow_lid_map VALUES ('123456', '41790000001');
      INSERT INTO whatsmeow_lid_map VALUES ('555', '41790000005');
      INSERT INTO whatsmeow_device VALUES ('me', x'00');`);
    db.close();
    expect(readContactNames(file).names).toEqual({
      "+41790000001": "Erik Lund",
      "whatsapp-lid-123456": "Erik Lund",
      "+41790000002": "Lea",
      "whatsapp-lid-999": "Hidden Friend",
    });
  });

  it("maps the names people set for themselves (push names, business names) to both their keys", () => {
    const file = join(mkdtempSync(join(tmpdir(), "names-")), "bridge.db");
    const db = new DatabaseSync(file);
    db.exec(`CREATE TABLE whatsmeow_contacts (our_jid TEXT, their_jid TEXT, first_name TEXT, full_name TEXT, push_name TEXT, business_name TEXT, redacted_phone TEXT);
      CREATE TABLE whatsmeow_lid_map (lid TEXT, pn TEXT);
      INSERT INTO whatsmeow_contacts VALUES ('me', '41790000001@s.whatsapp.net', NULL, 'Erik Lund', 'E.', NULL, NULL);
      INSERT INTO whatsmeow_contacts VALUES ('me', '555@lid', NULL, NULL, 'Hidden Pusher', NULL, NULL);
      INSERT INTO whatsmeow_contacts VALUES ('me', '41790000004@s.whatsapp.net', NULL, NULL, NULL, 'Bakery Ltd', NULL);
      INSERT INTO whatsmeow_lid_map VALUES ('123456', '41790000001');
      INSERT INTO whatsmeow_lid_map VALUES ('555', '41790000005');`);
    db.close();
    expect(readContactNames(file).aliases).toEqual({
      "+41790000001": "E.",
      "whatsapp-lid-123456": "E.",
      "whatsapp-lid-555": "Hidden Pusher",
      "+41790000005": "Hidden Pusher",
      "+41790000004": "Bakery Ltd",
    });
  });
});

// The WhatsApp and LinkedIn bridges' config: their own example config, with our changes on top.
// Pure functions, no disk.
import { parseDocument } from "yaml";

export const BRIDGES = ["whatsapp", "linkedin"] as const;
export type Bridge = (typeof BRIDGES)[number];

export interface BridgePlace {
  /** The Matrix server's name (the part after ":" in user ids). */
  server: string;
  /** Where the Matrix server listens, e.g. http://127.0.0.1:6167. */
  matrixUrl: string;
  /** The port this bridge listens on, on 127.0.0.1 only. */
  port: number;
  /** The bridge's own folder (absolute): its SQLite database goes there. */
  dir: string;
}

/**
 * Our changes on top of a bridge's example config: talk to our own Matrix server on this machine,
 * listen on 127.0.0.1 only, SQLite inside its folder, history import on, encryption off, only the
 * owner may use it, info logs on stdout. Safe to apply again on every start (it only sets values).
 */
export function patchBridgeConfig(yaml: string, bridge: Bridge, at: BridgePlace): string {
  const doc = parseDocument(yaml);
  if (typeof doc.getIn(["appservice", "port"]) !== "number") throw new Error(`${bridge}: config has no appservice.port`);
  doc.setIn(["homeserver", "address"], at.matrixUrl);
  doc.setIn(["homeserver", "domain"], at.server);
  doc.setIn(["appservice", "address"], bridgeUrl(at.port));
  doc.setIn(["appservice", "hostname"], "127.0.0.1");
  doc.setIn(["appservice", "port"], at.port);
  doc.setIn(["database", "type"], "sqlite3-fk-wal");
  doc.setIn(["database", "uri"], `file:${at.dir}/bridge.db?_txlock=immediate`);
  doc.setIn(["bridge", "permissions"], doc.createNode({ [`@owner:${at.server}`]: "admin" }));
  doc.setIn(["backfill", "enabled"], true);
  doc.setIn(["encryption", "allow"], false);
  doc.setIn(["encryption", "default"], false);
  doc.setIn(["logging", "min_level"], "info");
  doc.setIn(["logging", "writers"], doc.createNode([{ type: "stdout", format: "json" }]));
  // mautrix-linkedin creates rooms for only the 10 most recent conversations at connect (seen on a real
  // account: 11 of 58). 50 covers a busy LinkedIn user's last 14 days; older ones appear when someone writes.
  if (bridge === "linkedin") doc.setIn(["network", "sync", "create_limit"], 50);
  // One bridge per person, so the names from the owner's own phone contacts are the right ones (the default
  // leaves .FullName out for shared bridges). Seen on a real account: 111 of 182 contacts showed as numbers.
  if (bridge === "whatsapp") doc.setIn(["network", "displayname_template"], '{{or .FullName .BusinessName .PushName .Phone .RedactedPhone "Unknown user"}}');
  return doc.toString({ indent: 4 });
}

/** The bridge's registration as the Matrix server reads it: same tokens, the bridge's current address. */
export function patchRegistration(yaml: string, port: number): string {
  const doc = parseDocument(yaml);
  if (typeof doc.get("as_token") !== "string") throw new Error("registration has no as_token");
  doc.set("url", bridgeUrl(port));
  return doc.toString();
}

export function bridgeUrl(port: number): string {
  return `http://127.0.0.1:${port}`;
}

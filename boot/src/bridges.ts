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
  /** The double-puppeting registration's token: the bridge acts as the owner (read markers, archive and mute tags). */
  doublePuppetToken?: string;
  /** WhatsApp: the name the owner's phone lists under linked devices (the bridge's default is "Mautrix-WhatsApp bridge"). */
  deviceName?: string;
}

/**
 * An SQLite file URI. Unix: `file:/abs/path`. Windows (a drive letter, backslashes): SQLite wants
 * `file:///C:/abs/path`, with forward slashes and spaces escaped.
 */
export function sqliteFileUri(path: string): string {
  if (!/^[A-Za-z]:[\\/]/.test(path)) return `file:${path}`;
  return `file:///${encodeURI(path.replace(/\\/g, "/"))}`;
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
  doc.setIn(["database", "uri"], `${sqliteFileUri(`${at.dir}/bridge.db`)}?_txlock=immediate`);
  doc.setIn(["bridge", "permissions"], doc.createNode({ [`@owner:${at.server}`]: "admin" }));
  doc.setIn(["backfill", "enabled"], true);
  doc.setIn(["encryption", "allow"], false);
  doc.setIn(["encryption", "default"], false);
  doc.setIn(["logging", "min_level"], "info");
  doc.setIn(["logging", "writers"], doc.createNode([{ type: "stdout", format: "json" }]));
  // mautrix-linkedin creates rooms for only the 10 most recent conversations at connect (seen on a real
  // account: 11 of 58). 50 covers a busy LinkedIn user's last 14 days; older ones appear when someone writes.
  if (bridge === "linkedin") doc.setIn(["network", "sync", "create_limit"], 50);
  // Archive, mute and read state follow the phone: archived chats get the m.lowpriority tag, and tags and
  // mutes keep syncing after the room is made (not only once). The bridge sets them, and the owner's read
  // markers, as the owner through double puppeting (a second registration on our own server, setup.ts).
  // LinkedIn's bridge (v26.11) has no archive_tag: an archive done in LinkedIn doesn't reach us.
  if (bridge === "whatsapp") doc.setIn(["network", "archive_tag"], "m.lowpriority");
  doc.setIn(["bridge", "tag_only_on_create"], false);
  doc.setIn(["bridge", "mute_only_on_create"], false);
  doc.setIn(["bridge", "only_bridge_tags"], doc.createNode(["m.favourite", "m.lowpriority"]));
  if (at.doublePuppetToken) doc.setIn(["double_puppet", "secrets"], doc.createNode({ [at.server]: `as_token:${at.doublePuppetToken}` }));
  doc.setIn(["double_puppet", "servers"], doc.createNode({}));
  // One bridge per person, so the names from the owner's own phone contacts are the right ones (the default
  // leaves .FullName out for shared bridges). Seen on a real account: 111 of 182 contacts showed as numbers.
  if (bridge === "whatsapp" && at.deviceName) doc.setIn(["network", "os_name"], at.deviceName);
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

/**
 * The double-puppeting registration (mautrix's "appservice method"): no address of its own; its token lets
 * a bridge log in as the owner on our own server, which only boot and the bridges can reach.
 */
export function doublePuppetRegistration(server: string, token: string, hsToken: string): string {
  const esc = server.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return `id: doublepuppet\nurl: null\nas_token: ${token}\nhs_token: ${hsToken}\nsender_localpart: doublepuppet-${token.slice(0, 8).toLowerCase().replace(/[^a-z0-9]/g, "x")}\nrate_limited: false\nnamespaces:\n  users:\n    - regex: '@owner:${esc}'\n      exclusive: false\n`;
}

export function bridgeUrl(port: number): string {
  return `http://127.0.0.1:${port}`;
}

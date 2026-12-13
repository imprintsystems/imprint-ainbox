import { log, now } from "@/db/store";
import {
  ACTIVE_STATES,
  type Artifact,
  type ArtifactKind,
  type Loop,
  type NeverRule,
  type Person,
  type RawSignal,
  type ShadowPattern,
  type Store,
} from "@/engine/types";

export class FirewallError extends Error {
  constructor() {
    super("Blocked: Personal contacts can never sync to CRM or Work Lenses.");
    this.name = "FirewallError";
  }
}

export class Gate2Error extends Error {
  constructor(kind: ArtifactKind) {
    super(`Blocked: ${kind} goes out to another person and needs your explicit approval.`);
    this.name = "Gate2Error";
  }
}

export const OUTWARD_KINDS: ArtifactKind[] = ["reply_email", "reply_whatsapp", "reply_linkedin", "reply_slack", "offer_doc"];
export const GRADUATABLE_KINDS: ArtifactKind[] = ["crm_update", "archive_cold_pitch", "meeting_brief"];

export function isDryRun(): boolean {
  return process.env.DRY_RUN !== "false";
}

export type MailAction =
  | { kind: "save-draft"; account: string }
  | { kind: "delete-draft"; account: string; draftId: string }
  | { kind: "send"; account: string; draftId: string }
  | { kind: "copy-to-sent"; account: string; draftId: string }
  | { kind: "label"; account: string; labels: string[] };

/**
 * Every write to a mailbox (IMAP) and every send (SMTP). Saving a draft is free. Deleting a draft only
 * for Imprint's own drafts. Sending only the draft the owner pressed Send on, once its Undo window is
 * over (engine/sending.ts marks it "sending"), with DRY_RUN off, and its copy to Sent then. Labels:
 * only the owner's own labels (Label_…), never Inbox, Unread, Spam or Trash, so nothing is archived,
 * marked read or deleted. Nothing else: no send without a press, no MCP path, no moving or deleting mail.
 */
export function assertMailAction(store: Store, a: MailAction) {
  if (a.kind === "save-draft") return;
  if (a.kind === "delete-draft") {
    const ours = Object.values(store.gmailThreads ?? {}).some((t) => t.draftId === a.draftId) || store.gmailSends?.some((s) => s.draftId === a.draftId);
    if (ours) return;
    log(store, "guard_block", `Mail: deleting draft ${a.draftId} blocked, it isn't one Imprint saved`);
    throw new Gate2Error("reply_email");
  }
  if (a.kind === "send" || a.kind === "copy-to-sent") {
    const due = store.gmailSends?.some((s) => s.state === "sending" && s.account === a.account && s.draftId === a.draftId && s.sendAt <= Date.now());
    if (due && !isDryRun()) return;
    log(store, "guard_block", `Mail: send of draft ${a.draftId} blocked${isDryRun() ? " while DRY_RUN is on" : ", no Send press waiting for it"}`);
    throw new Gate2Error("reply_email");
  }
  if (a.kind === "label") {
    if (a.labels.length > 0 && a.labels.every((l) => /^Label_.+/.test(l))) return;
    log(store, "guard_block", `Mail: label change blocked, only the owner's own labels may change`);
    throw new Gate2Error("reply_email");
  }
  log(store, "guard_block", `Mail: ${(a as { kind: string }).kind} blocked`);
  throw new Gate2Error("reply_email");
}

const SLACK_READ = new Set(["conversations.list", "conversations.history", "conversations.info", "conversations.members", "users.info", "search.messages", "auth.test"]);

export function assertSlackRequest(store: Store, method: string) {
  if (SLACK_READ.has(method)) return;
  if (method === "chat.postMessage" && !isDryRun()) return;
  // Disconnect: Slack forgets the owner's grant (sends nothing to anyone).
  if (method === "auth.revoke") return;
  log(store, "guard_block", `Slack: ${method} blocked${method === "chat.postMessage" ? " while DRY_RUN is on" : ""}`);
  throw new Gate2Error("reply_slack");
}

const MATRIX_ROOM = "/_matrix/client/v3/rooms/[^/]+";

/**
 * Every call the backend makes to the inbox's Matrix server. Reading, accepting the bridges'
 * invites and saving the sync filter are free; a message into a bridged room is the only
 * outward write, and only once DRY_RUN is off (the caller has the user's Send press).
 */
export function assertMatrixRequest(store: Store, method: string, path: string) {
  const p = path.split("?")[0];
  if (method === "GET") return;
  if (method === "POST" && new RegExp(`^${MATRIX_ROOM}/join$`).test(p)) return;
  if (method === "POST" && /^\/_matrix\/client\/v3\/user\/[^/]+\/filter$/.test(p)) return;
  if (method === "PUT" && new RegExp(`^${MATRIX_ROOM}/send/m\\.room\\.message/[^/]+$`).test(p) && !isDryRun()) return;
  // A reaction the owner picked (matrix/reactions.ts), and taking back the owner's own reaction, never
  // anything else (no deleting messages): as a message, only once DRY_RUN is off.
  if (method === "PUT" && new RegExp(`^${MATRIX_ROOM}/send/m\\.reaction/[^/]+$`).test(p) && !isDryRun()) return;
  const redact = p.match(new RegExp(`^${MATRIX_ROOM}/redact/([^/]+)/[^/]+$`));
  if (method === "PUT" && redact && !isDryRun()) {
    const id = decodeURIComponent(redact[1]);
    if (store.signals.some((s) => s.reactions?.some((r) => r.own && r.eventId === id))) return;
  }
  // Read, unread and archive passed on to the app (the owner did it here): nothing is sent to anyone but
  // the read mark, as when reading on the phone. Only the archive tag, only "marked unread".
  if (method === "POST" && new RegExp(`^${MATRIX_ROOM}/receipt/m\\.read/[^/]+$`).test(p)) return;
  if (method === "PUT" && /^\/_matrix\/client\/v3\/user\/[^/]+\/rooms\/[^/]+\/account_data\/m\.marked_unread$/.test(p)) return;
  if ((method === "PUT" || method === "DELETE") && /^\/_matrix\/client\/v3\/user\/[^/]+\/rooms\/[^/]+\/tags\/m\.lowpriority$/.test(p)) return;
  log(store, "guard_block", `Matrix: ${method} ${p} blocked${p.includes("/send/") ? " while DRY_RUN is on" : ""}`);
  throw new Gate2Error("reply_whatsapp");
}

/** The bridges' API: connect/disconnect accounts, search people, open a chat. Never messages. */
export function assertBridgeRequest(store: Store, method: string, path: string) {
  const p = path.split("?")[0];
  if (method === "GET") return;
  if (method === "POST" && /^\/_matrix\/provision\/v3\/(login\/start\/[^/]+|login\/step\/[^/]+\/[^/]+\/[^/]+|logout\/[^/]+|search_users)$/.test(p)) return;
  // Opening a chat with a contact (the owner pressed it): makes the room, sends nothing.
  if (method === "POST" && /^\/_matrix\/provision\/v3\/create_dm\/[^/]+$/.test(p)) return;
  log(store, "guard_block", `Bridge: ${method} ${p} blocked`);
  throw new Gate2Error("reply_whatsapp");
}

export function assertGmailDraft(store: Store, artifact: Artifact, auth: Authorization | null) {
  if (artifact.kind !== "reply_email") throw new Error(`${artifact.kind} can't go into your Drafts`);
  assertGate2(store, artifact, auth);
}

export function assertWorkScope(store: Store, person: Person, what: string) {
  if (person.scope !== "work") {
    log(store, "guard_block", `Firewall: ${what} for ${person.displayName} blocked (personal)`);
    throw new FirewallError();
  }
}

export type Authorization =
  | { kind: "user_approval"; userId: string }
  | { kind: "zero_touch"; pattern: ShadowPattern };

export function assertGate2(store: Store, artifact: Artifact, auth: Authorization | null) {
  const outward = OUTWARD_KINDS.includes(artifact.kind);
  if (auth?.kind === "user_approval") return;
  if (auth?.kind === "zero_touch") {
    const p = auth.pattern;
    const ok = outward
      ? p.graduatedZeroTouch && p.userExplicitlyEnabledOutward && p.patternKey === artifact.shadowPatternKey
      : p.graduatedZeroTouch && p.reversible && GRADUATABLE_KINDS.includes(artifact.kind) && p.patternKey === artifact.shadowPatternKey;
    if (ok) return;
  }
  log(store, "guard_block", `Gate 2: ${artifact.kind} held, no approval`);
  throw new Gate2Error(artifact.kind);
}

function senderKeys(signal: RawSignal): string[] {
  const out: string[] = [];
  if (signal.from.email) out.push(signal.from.email.toLowerCase());
  if (signal.from.phone) out.push(signal.from.phone);
  if (signal.from.linkedin) out.push(signal.from.linkedin.toLowerCase());
  return out;
}

export function matchNever(store: Store, signal: RawSignal): NeverRule | null {
  const senders = senderKeys(signal);
  const domain = signal.from.email?.split("@")[1]?.toLowerCase();
  const text = `${signal.subject ?? ""} ${signal.text}`.toLowerCase();
  for (const rule of store.neverRules) {
    const pattern = rule.pattern.toLowerCase();
    if (rule.matchType === "sender" && senders.includes(pattern)) return rule;
    if (rule.matchType === "domain" && domain === pattern) return rule;
    if (rule.matchType === "channel_topic") {
      const [channel, ...words] = pattern.split(":");
      if (channel === signal.channel && words.join(":").split("|").some((w) => text.includes(w))) return rule;
    }
  }
  return null;
}

export function activeLoopFor(store: Store, personId: string): Loop | undefined {
  return store.loops.find((l) => l.personId === personId && ACTIVE_STATES.includes(l.state));
}

export function assertSingleActiveLoop(store: Store, personId: string) {
  const n = store.loops.filter((l) => l.personId === personId && ACTIVE_STATES.includes(l.state)).length;
  if (n > 1) throw new Error(`Invariant broken: ${n} active loops for one person`);
}

export async function executeOnce<T>(store: Store, artifact: Artifact, run: () => Promise<T> | T): Promise<T | null> {
  if (artifact.executedAt) {
    log(store, "guard_block", `Idempotency: ${artifact.idempotencyKey} already executed`);
    return null;
  }
  artifact.executedAt = now(store);
  try {
    return await run();
  } catch (err) {
    artifact.executedAt = undefined;
    throw err;
  }
}

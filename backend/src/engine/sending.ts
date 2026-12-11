// Email sending with Undo. Pressing Send has already saved the draft in the mailbox's Drafts; here it
// is held for SEND_DELAY_MS (the backend keeps the timer, the page shows it from sendAt), then sent
// over SMTP (mail/drafts.ts). Closing the page does not stop it. Undo before sendAt cancels it; a
// restart or a server error leaves it failed, and the mail stays in Drafts. Only the owner's Send
// press creates a send (approve/sendOwn); the guard refuses a send for anything else, MCP included.
import { isDryRun } from "@/db/guards";
import { id, log } from "@/db/store";
import { saveStore } from "@/db/persist";
import { gmailThreadFor, threadKey } from "@/mail/accounts";
import { sendDraft } from "@/mail/drafts";
import type { Artifact, GmailSend, Loop, MessagePayload, Person, Store } from "./types";

export const SEND_DELAY_MS = 5_000;
/** Sends shown to the page: pending ones and those that ended in the last few minutes. */
const SHOWN_MS = 5 * 60_000;
const timers = new Map<string, ReturnType<typeof setTimeout>>();

export function pendingSendFor(store: Store, personId: string): GmailSend | undefined {
  return store.gmailSends?.find((s) => s.personId === personId && (s.state === "pending" || s.state === "sending"));
}

/**
 * Called right after Send saved the draft. DRY_RUN on: nothing is held, the draft just stays (null).
 * A second press while one is pending for this person returns the pending one.
 */
export function scheduleSend(store: Store, x: { person: Person; loop?: Loop; artifact: Artifact; account: string; draftId: string; payload: MessagePayload }): GmailSend | null {
  if (isDryRun()) return null;
  const already = pendingSendFor(store, x.person.id);
  if (already) return already;
  const t = Date.now();
  const send: GmailSend = {
    id: id("send"),
    personId: x.person.id,
    loopId: x.loop?.id,
    artifactId: x.artifact.id,
    account: x.account,
    draftId: x.draftId,
    to: x.payload.to,
    subject: x.payload.subject,
    body: x.payload.body,
    pressedAt: t,
    sendAt: t + SEND_DELAY_MS,
    state: "pending",
  };
  store.gmailSends = [send, ...(store.gmailSends ?? []).filter((s) => t - s.pressedAt < 24 * 3_600_000)];
  if (x.loop) {
    x.loop.state = "waiting_on";
    x.loop.summary = `Sending “${x.payload.subject || "no subject"}”`;
    x.loop.waitingLabel = `Sending from ${x.account}…`;
    x.loop.waitingNudgeAt = undefined;
    x.loop.decayLabel = undefined;
  }
  log(store, "execute", `Sending to ${x.payload.to} from ${x.account} in ${SEND_DELAY_MS / 1000} s (undo possible)`);
  timers.set(send.id, setTimeout(() => void fire(store, send.id), SEND_DELAY_MS));
  return send;
}

/** Undo: only before sendAt. The card comes back with the text as it was sent. */
export function undoSend(store: Store, sendId: string): GmailSend {
  const s = store.gmailSends?.find((x) => x.id === sendId);
  if (!s) throw new Error("Send not found");
  if (s.state !== "pending" || Date.now() >= s.sendAt) throw new Error(s.state === "sent" ? "Already sent" : s.state === "cancelled" ? "Already undone" : "Too late to undo");
  clearTimeout(timers.get(s.id));
  timers.delete(s.id);
  s.state = "cancelled";
  reopen(store, s);
  log(store, "execute", `Undone: the email to ${s.to} was not sent (still in your Drafts)`);
  saveStore(store);
  return s;
}

async function fire(store: Store, sendId: string) {
  timers.delete(sendId);
  const s = store.gmailSends?.find((x) => x.id === sendId);
  if (!s || s.state !== "pending") return;
  // Timers can fire a millisecond before the clock says so; the guard only lets a due send out.
  const early = s.sendAt - Date.now();
  if (early > 0) return void timers.set(sendId, setTimeout(() => void fire(store, sendId), early + 5));
  s.state = "sending";
  try {
    if (isDryRun()) throw new Error("Sending was turned off (DRY_RUN)");
    await sendDraft(store, s.account, s.draftId, s.to);
    s.state = "sent";
    s.sentAt = Date.now();
    markSent(store, s);
    log(store, "execute", `Sent your email to ${s.to} from ${s.account}`);
  } catch (err) {
    s.state = "failed";
    s.error = `Not sent: ${err instanceof Error ? err.message : String(err)}. It's still in your Drafts.`;
    reopen(store, s);
    log(store, "guard_block", `Email to ${s.to} not sent: ${s.error}`);
  }
  saveStore(store);
}

/** On start: a send whose timer died with the process did not go out. */
export function failInterruptedSends(store: Store) {
  for (const s of store.gmailSends ?? [])
    if (s.state === "pending" || s.state === "sending") {
      s.state = "failed";
      s.error = "Not sent: Imprint restarted before sending. It's still in your Drafts.";
      reopen(store, s);
    }
}

function markSent(store: Store, s: GmailSend) {
  // The draft is gone (it became the sent message): the next reply makes a new one.
  const ref = gmailThreadFor(store, s.to, s.account);
  if (ref?.draftId === s.draftId) store.gmailThreads![ref.key] = { ...store.gmailThreads![ref.key], draftId: undefined };
  else {
    const k = threadKey(s.account, s.to);
    if (store.gmailThreads?.[k]?.draftId === s.draftId) store.gmailThreads[k] = { ...store.gmailThreads[k], draftId: undefined };
  }
  const loop = s.loopId ? store.loops.find((l) => l.id === s.loopId) : undefined;
  const person = store.people.find((p) => p.id === s.personId);
  if (!loop || !person) return;
  const days = 3;
  const first = person.displayName.split(" ")[0];
  loop.state = "waiting_on";
  loop.summary = s.subject ? `Sent “${s.subject}”` : "Sent an email";
  loop.waitingLabel = `Sent from ${s.account}. Will draft a nudge in ${days} days if ${first} stays silent`;
  loop.waitingNudgeAt = Date.now() + days * 86_400_000;
  loop.nudge = { kind: "reply_email", payload: { to: s.to, subject: s.subject, body: `Hi ${first}, bringing this back to the top of your inbox. Any thoughts?` } };
}

/** Undone or failed: the card is ready again with the draft as it was pressed. */
function reopen(store: Store, s: GmailSend) {
  const a = store.artifacts.find((x) => x.id === s.artifactId);
  if (a && s.loopId) {
    a.executedAt = undefined;
    a.payload = { ...(a.payload as MessagePayload), to: s.to, subject: s.subject, body: s.body };
  }
  const loop = s.loopId ? store.loops.find((l) => l.id === s.loopId) : undefined;
  if (loop) {
    loop.state = "ready";
    loop.summary = s.subject || loop.summary;
    loop.waitingLabel = undefined;
    loop.waitingNudgeAt = undefined;
  }
}

/** For /api/state: what the page needs to show the countdown, Undo and errors. */
export function sendsView(store: Store) {
  const t = Date.now();
  return (store.gmailSends ?? [])
    .filter((s) => s.state === "pending" || s.state === "sending" || t - (s.sentAt ?? s.sendAt) < SHOWN_MS)
    // The text comes back only when it did not go out, so the composer can be filled again.
    .map(({ body, draftId: _d, ...s }) => ({ ...s, body: s.state === "cancelled" || s.state === "failed" ? body : undefined, personName: store.people.find((p) => p.id === s.personId)?.displayName ?? s.to }));
}

/** For tests. */
export function clearSendTimers() {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
}

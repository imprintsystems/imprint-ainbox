import { OUTWARD_KINDS, assertGate2, assertGmailDraft, assertSingleActiveLoop, assertWorkScope, executeOnce, FirewallError } from "@/db/guards";
import { id, log, now } from "@/db/store";
import { attio } from "@/integrations/crm";
import { sendChat } from "@/integrations/chats";
import { sendSlack } from "@/integrations/slack";
import { complete } from "@/integrations/claude";
import { extractStyleNotes } from "@/integrations/docs";
import { gmailConnected, gmailThreadFor, replySubject, simulateEmail } from "@/mail/accounts";
import { saveGmailDraft } from "@/mail/drafts";
import { draftWithContext, learnRuleFromEdit } from "./drafting";
import { pendingSendFor, scheduleSend } from "./sending";
import { closeFollowupsForLoop, openFollowups } from "./followups";
import { KIND_INSTRUCTION, REPLY_INSTRUCTION } from "./instructions";
import { useQuota } from "./judgments";
import { applyLenses, learnFromClarify, learnFromEdit, refreshOpenDrafts } from "./precedents";
import { graduationText, patternFor, predict, score } from "./shadow";
import { DISCOUNT, WEEKDAYS, isMessage, mapSentences, textOf, withText } from "./text";
import { ACTIVE_STATES } from "./types";
import type {
  Artifact,
  Channel,
  ArtifactKind,
  CrmPayload,
  CrmRecord,
  DraftSpec,
  Loop,
  MessagePayload,
  OfferContext,
  Payload,
  Person,
  PrepHint,
  RawSignal,
  WhyItem,
  ShadowPattern,
  Store,
} from "./types";

const first = (p: Person) => p.displayName.split(" ")[0];

const inflight: Promise<unknown>[] = [];
export function track(p: Promise<unknown>) {
  inflight.push(p);
}
export async function settle() {
  while (inflight.length) await inflight.shift();
}

export function labelFor(kind: ArtifactKind, person: Person): string {
  switch (kind) {
    case "reply_email":
      return `Send to ${first(person)}`;
    case "reply_whatsapp":
      return `Send to ${first(person)} on WhatsApp`;
    case "reply_linkedin":
      return `Send to ${first(person)} on LinkedIn`;
    case "reply_slack":
      return `Send to ${first(person)} on Slack`;
    case "crm_update":
      return "Update Attio";
    case "offer_doc":
      return "Attach offer";
    case "meeting_brief":
      return "Got it";
    case "archive_cold_pitch":
      return "Archive";
  }
}

function addArtifact(store: Store, loop: Loop, person: Person, spec: DraftSpec): Artifact | null {
  if (spec.kind === "crm_update" && person.scope !== "work") {
    log(store, "guard_block", `Firewall: skipped CRM draft for ${person.displayName} (personal)`);
    return null;
  }
  const a: Artifact = {
    id: id("art"),
    loopId: loop.id,
    kind: spec.kind,
    primaryActionLabel: labelFor(spec.kind, person),
    draftPayload: spec.payload,
    payload: spec.payload,
    requiresGate2: OUTWARD_KINDS.includes(spec.kind),
    idempotencyKey: id("idem"),
    shadowPatternKey: spec.shadowPatternKey,
  };
  store.artifacts.push(a);
  applyLenses(store, person, a);
  if (spec.shadowPatternKey) {
    const pattern = patternFor(store, spec.shadowPatternKey, person.scope);
    if (pattern) {
      predict(store, pattern, person, a.payload);
      if (pattern.graduatedZeroTouch) track(autoExecute(store, loop, person, a, pattern));
    }
  }
  return a;
}

export function artifactsOf(store: Store, loop: Loop) {
  return store.artifacts.filter((a) => a.loopId === loop.id);
}

function applyHint(loop: Loop, hint: PrepHint, store: Store) {
  loop.triggerType = hint.trigger;
  loop.summary = hint.summary;
  loop.decayLabel = hint.decayLabel;
  loop.decayAt = hint.decayInMin !== undefined ? now(store) + hint.decayInMin * 60_000 : undefined;
  loop.priorityScore = hint.priority;
  if (hint.offerContext) loop.offerContext = hint.offerContext;
  if (hint.nudge) loop.nudge = hint.nudge;
}

export function prepLoop(store: Store, loop: Loop, person: Person, hint: PrepHint) {
  applyHint(loop, hint, store);
  if (hint.clarify) {
    loop.state = "needs_clarify";
    loop.clarify = { question: hint.clarify.question, pills: hint.clarify.pills };
    loop.clarifyOptions = hint.clarify.resolutions;
    return;
  }
  for (const d of hint.drafts) addArtifact(store, loop, person, d);
  if (loop.offerContext) {
    if (store.examples.length >= 3) generateOffer(store, loop, person);
    else loop.offerUnlockPrompt = true;
  }
  attachGraduationOffer(store, loop, person);
  if (loop.state !== "handled_silent") loop.state = "ready";
  if (!artifactsOf(store, loop).some((a) => !a.executedAt)) {
    loop.state = "handled_silent";
  }
}

export function refreshLoop(store: Store, loop: Loop, person: Person, hint: PrepHint) {
  applyHint(loop, { ...hint, priority: Math.max(hint.priority, loop.priorityScore) }, store);
  for (const d of hint.drafts) {
    const existing = artifactsOf(store, loop).find((a) => a.kind === d.kind && !a.executedAt);
    if (existing) {
      existing.draftPayload = d.payload;
      existing.finalPayload = undefined;
      applyLenses(store, person, existing);
    } else addArtifact(store, loop, person, d);
  }
  if (loop.offerContext && store.examples.length >= 3) generateOffer(store, loop, person);
}

function attachGraduationOffer(store: Store, loop: Loop, person: Person) {
  for (const a of artifactsOf(store, loop)) {
    if (!a.shadowPatternKey || a.executedAt) continue;
    const p = patternFor(store, a.shadowPatternKey, person.scope);
    if (p?.offerPending) loop.graduationOffer = { patternKey: p.patternKey, text: graduationText(p) };
  }
}

export function attachPendingGraduations(store: Store) {
  for (const loop of store.loops) {
    if (loop.state !== "ready" || loop.graduationOffer) continue;
    const person = store.people.find((p) => p.id === loop.personId);
    if (person) attachGraduationOffer(store, loop, person);
  }
}

export function createColdPitchLoop(store: Store, person: Person, signal: RawSignal): Loop {
  const loop: Loop = {
    id: id("loop"),
    personId: person.id,
    state: "prepping",
    triggerType: "inbound_push",
    summary: `Cold pitch from ${person.company ?? person.displayName}`,
    priorityScore: 0.05,
    createdAt: now(store),
    updatedAt: now(store),
  };
  store.loops.push(loop);
  addArtifact(store, loop, person, {
    kind: "archive_cold_pitch",
    payload: { subject: signal.subject ?? signal.text.slice(0, 60) },
    shadowPatternKey: "archive_cold_pitch",
  });
  loop.state = artifactsOf(store, loop).every((a) => a.executedAt) ? "handled_silent" : "ready";
  return loop;
}

export function renderOffer(ctx: OfferContext, person: Person, styleNotes: string[]): string {
  const terms = styleNotes.find((n) => /on signing/.test(n)) ?? "50% on signing, rest on delivery";
  return [
    `# ${ctx.client} x Imprint pilot`,
    `Prepared for ${person.displayName}, ${ctx.client}`,
    "",
    "## Goal",
    "Every customer follow-up goes out the same day, with the CRM kept current without manual logging.",
    "",
    "## Scope",
    ...ctx.scope.map((s) => `- ${s}`),
    "",
    "## Price",
    `â¬${ctx.hourlyRate}/hour (approx. ${ctx.hours} hours). 10% discount if signed before the 20th.`,
    "",
    "## Terms",
    `${terms}. Valid for 30 days.`,
    "",
    "## Timeline",
    `Kick-off within a week of signing, live before ${ctx.deadline}.`,
  ].join("\n");
}

export function generateOffer(store: Store, loop: Loop, person: Person) {
  if (!loop.offerContext) return;
  assertWorkScope(store, person, "Offer drafting");
  loop.offerUnlockPrompt = false;
  const notes = store.examples.flatMap((e) => e.styleNotes);
  const docMd = renderOffer(loop.offerContext, person, notes);
  const existing = artifactsOf(store, loop).find((a) => a.kind === "offer_doc" && !a.executedAt);
  if (existing) {
    existing.draftPayload = { title: `${loop.offerContext.client} pilot offer`, docMd };
    existing.finalPayload = undefined;
    applyLenses(store, person, existing);
  } else addArtifact(store, loop, person, { kind: "offer_doc", payload: { title: `${loop.offerContext.client} pilot offer`, docMd } });
  const msg = artifactsOf(store, loop).find((a) => a.kind === "reply_email" && !a.executedAt);
  if (msg && !textOf(msg.kind, msg.draftPayload).includes("offer attached")) {
    const body = (msg.draftPayload as MessagePayload).body.replace(/\n\nBest,\nErik$/, "\n\nThe offer is attached as a PDF.\n\nBest,\nErik");
    msg.draftPayload = { ...(msg.draftPayload as MessagePayload), body };
    applyLenses(store, person, msg);
  }
}

export function uploadExamples(store: Store, docs: { title: string; text: string }[]) {
  const notes = extractStyleNotes(docs.map((d) => d.text));
  for (const d of docs)
    store.examples.push({ id: id("ex"), kind: "offer_proposal", title: d.title, extractedText: d.text, styleNotes: notes, createdAt: now(store) });
  if (notes.some((n) => n.startsWith("Flat project fee")) && !store.lenses.some((l) => l.ruleKey === "flat_fee" && l.scope === "work")) {
    store.lenses.unshift({
      id: id("lens"),
      scope: "work",
      domain: "offer_structure",
      ruleKey: "flat_fee",
      title: "Flat fees, not hourly",
      instruction: "Quote one flat project fee, never an hourly breakdown.",
      sourceLabel: "per past proposals",
      confidence: 0.8,
      shareableWithTeam: false,
      active: true,
      transform: "flat_fee",
      updatedAt: now(store),
    });
    log(store, "lens", 'New work lens "Flat fees, not hourly" (per past proposals)');
  }
  for (const loop of store.loops) {
    if (loop.state !== "ready" || !loop.offerContext) continue;
    const person = store.people.find((p) => p.id === loop.personId);
    if (person?.scope === "work") generateOffer(store, loop, person);
  }
  refreshOpenDrafts(store, "work");
  return notes;
}

export function inGmail(person: Person) {
  return !person.sample && gmailConnected();
}

export async function useInGmail(store: Store, loop: Loop, person: Person, artifactId: string, body?: string) {
  const a = artifactsOf(store, loop).find((x) => x.id === artifactId && !x.executedAt);
  if (!a) throw new Error("Draft not found");
  if (!inGmail(person)) return null;
  assertGmailDraft(store, a, { kind: "user_approval", userId: "owner" });
  const payload = { ...(a.payload as MessagePayload), ...(body !== undefined ? { body } : {}) };
  await saveGmailDraft(store, payload, person.account);
  loop.updatedAt = now(store);
  return { savedTo: "gmail" };
}

async function run(store: Store, person: Person, a: Artifact, payload: Payload): Promise<unknown> {
  switch (a.kind) {
    case "reply_email":
      if (inGmail(person)) return saveGmailDraft(store, payload as MessagePayload, person.account);
      return simulateEmail(store, payload as MessagePayload);
    case "reply_whatsapp":
      return sendChat(store, "whatsapp", (payload as MessagePayload).to, (payload as MessagePayload).body, quotable(store, person, (payload as MessagePayload).replyTo));
    case "reply_linkedin":
      return sendChat(store, "linkedin", (payload as MessagePayload).to, (payload as MessagePayload).body);
    case "reply_slack":
      return sendSlack(store, (payload as MessagePayload).to, (payload as MessagePayload).body);
    case "crm_update":
      return attio.apply(store, person, payload as CrmPayload);
    case "offer_doc":
      store.outbox.unshift({ at: now(store), channel: "gmail", to: person.displayName, summary: "Offer PDF attached", dryRun: true });
      return null;
    case "archive_cold_pitch":
    case "meeting_brief":
      return null;
  }
}

export async function autoExecute(store: Store, loop: Loop, person: Person, a: Artifact, pattern: ShadowPattern) {
  try {
    assertGate2(store, a, { kind: "zero_touch", pattern });
    const previous = await executeOnce(store, a, () => run(store, person, a, a.payload));
    a.finalPayload = a.payload;
    a.undoPayload = previous;
    const text =
      a.kind === "crm_update"
        ? `Logged ${first(person)}'s ${person.company ?? ""} call and next step to Attio`.replace("  ", " ")
        : isMessage(a)
          ? `Replied to ${first(person)} on ${OWN_NAME[channelOfKind(a.kind)]}`
          : `Archived cold pitch from ${person.company ?? person.displayName}`;
    store.receipts.unshift({ id: id("rcpt"), loopId: loop.id, personId: person.id, artifactId: a.id, patternKey: pattern.patternKey, text, at: now(store), undone: false });
    log(store, "execute", `Zero-touch: ${text}`);
    if (artifactsOf(store, loop).every((x) => x.executedAt)) loop.state = "handled_silent";
  } catch (err) {
    if (!(err instanceof FirewallError)) throw err;
  }
}

export async function approve(store: Store, loop: Loop, person: Person, finals: Record<string, Payload>, skip: string[] = []) {
  // An email to this person is already counting down: a second press changes nothing (the text sent is the one pressed).
  if (pendingSendFor(store, person.id) && artifactsOf(store, loop).some((a) => a.kind === "reply_email" && !a.executedAt)) return { learned: null };
  loop.state = "executing";
  let learned: string | null = null;
  let sentMessage: Artifact | null = null;
  let savedDraft: { draftId: string; account: string } | null = null;
  try {
    for (const a of artifactsOf(store, loop)) {
      if (a.executedAt || skip.includes(a.id)) continue;
      const final = finals[a.id] ?? a.payload;
      assertGate2(store, a, { kind: "user_approval", userId: "owner" });
      if (a.kind === "crm_update") assertWorkScope(store, person, "CRM write");
      const lens = isMessage(a) && !person.sample && store.chatRoutes ? await learnRuleFromEdit(store, person, textOf(a.kind, a.payload), textOf(a.kind, final), channelOfKind(a.kind)) : null;
      if (lens) learned ??= `Learned: ${lens.title}. ${lens.instruction}`;
      else {
        const l = learnFromEdit(store, person, a, final);
        if (l && !learned) learned = l;
      }
      a.finalPayload = final;
      const result = await executeOnce(store, a, () => run(store, person, a, final));
      if (a.kind === "crm_update") a.undoPayload = result;
      if (a.kind === "reply_email" && inGmail(person) && result && typeof result === "object" && "draftId" in result) savedDraft = result as { draftId: string; account: string };
      if (a.shadowPatternKey) {
        const p = patternFor(store, a.shadowPatternKey, person.scope);
        if (p) score(store, p, person, a.kind, final);
      }
      if (isMessage(a)) {
        sentMessage = a;
        const p = final as MessagePayload;
        if (a.kind === "reply_email" && inGmail(person)) continue;
        store.signals.push({
          id: id("sig"),
          personId: person.id,
          loopId: loop.id,
          channel: channelOfKind(a.kind),
          direction: "outbound",
          externalId: `sent-${a.id}`,
          occurredAt: now(store),
          rawText: p.body,
          subject: p.subject,
          ...(a.kind === "reply_whatsapp" && quotable(store, person, p.replyTo) ? { replyTo: p.replyTo } : {}),
        });
      }
    }
  } catch (err) {
    loop.state = "ready";
    throw err;
  }
  loop.graduationOffer = undefined;
  closeFollowupsForLoop(store, loop);
  // Gmail: Send saved the draft; it goes out after the undo window (engine/sending.ts). DRY_RUN: it stays a draft.
  const held = sentMessage?.kind === "reply_email" && savedDraft ? scheduleSend(store, { person, loop, artifact: sentMessage, account: savedDraft.account, draftId: savedDraft.draftId, payload: sentMessage.finalPayload as MessagePayload }) : null;
  if (held) {
    loop.nudge = undefined;
  } else if (sentMessage?.kind === "reply_email" && inGmail(person)) {
    const sent = sentMessage.finalPayload as MessagePayload;
    loop.summary = `In your Drafts: “${sent.subject || "no subject"}”`;
    loop.decayLabel = undefined;
    loop.state = "waiting_on";
    loop.waitingNudgeAt = undefined;
    loop.waitingLabel = "Saved in your Drafts. Send it from your mail app";
    loop.nudge = undefined;
  } else if (sentMessage) {
    const days = 3;
    const sent = sentMessage.finalPayload as MessagePayload;
    loop.summary = sent.subject ? `Sent “${sent.subject}”` : `Replied on ${sentMessage.kind === "reply_whatsapp" ? "WhatsApp" : "LinkedIn"}`;
    loop.decayLabel = undefined;
    loop.state = "waiting_on";
    loop.waitingNudgeAt = now(store) + days * 86_400_000;
    loop.waitingLabel = `Will draft a nudge in ${days} days if ${first(person)} stays silent`;
    const body = `Hi ${first(person)}, bringing this back to the top of your inbox. Any thoughts?${sentMessage.kind === "reply_email" ? "\n\nBest,\nErik" : ""}`;
    const { replyTo: _quoted, ...sentTo } = sentMessage.finalPayload as MessagePayload;
    loop.nudge = { kind: sentMessage.kind, payload: { ...sentTo, body } };
  } else loop.state = "dismissed";
  loop.updatedAt = now(store);
  refreshOpenDrafts(store, person.scope);
  attachPendingGraduations(store);
  return { learned };
}

export type OwnChannel = "gmail" | "whatsapp" | "linkedin" | "slack";

/** A message of this person's WhatsApp chat that a reply may quote (its externalId), else undefined. */
function quotable(store: Store, person: Person, replyTo: string | undefined): string | undefined {
  if (!replyTo?.startsWith("matrix-")) return undefined;
  return store.signals.some((s) => s.personId === person.id && s.channel === "whatsapp" && s.externalId === replyTo) ? replyTo : undefined;
}

export async function sendOwn(store: Store, person: Person, channel: OwnChannel, body: string, subject?: string, replyTo?: string) {
  onItsApp(person, channel);
  const to = idOn(person, channel);
  if (!to) throw new Error(`No ${channel} address for ${person.displayName}`);
  if (!body.trim()) throw new Error("Nothing to send");
  const kind = kindOf(channel);
  // An email to this person is already counting down: a second press changes nothing (the text sent is the one pressed).
  if (kind === "reply_email" && pendingSendFor(store, person.id)) return;
  const quote = channel === "whatsapp" ? quotable(store, person, replyTo) : undefined;
  const payload: MessagePayload = { to, body, subject: channel === "gmail" ? subject : undefined, ...(quote ? { replyTo: quote } : {}) };
  const a: Artifact = {
    id: id("art"),
    loopId: `own-${person.id}`,
    kind,
    primaryActionLabel: labelFor(kind, person),
    draftPayload: payload,
    payload,
    requiresGate2: true,
    idempotencyKey: id("idem"),
  };
  store.artifacts.push(a);
  assertGate2(store, a, { kind: "user_approval", userId: "owner" });
  a.finalPayload = payload;
  const result = await executeOnce(store, a, () => run(store, person, a, payload));
  if (kind === "reply_email" && inGmail(person)) {
    const saved = result as { draftId: string; account: string } | null;
    if (saved && scheduleSend(store, { person, artifact: a, account: saved.account, draftId: saved.draftId, payload })) return;
    log(store, "execute", `Saved your email to ${person.displayName} in your Drafts`);
    return;
  }
  store.signals.push({ id: id("sig"), personId: person.id, channel, direction: "outbound", externalId: `sent-${a.id}`, occurredAt: now(store), rawText: body, subject: payload.subject, ...(quote ? { replyTo: quote } : {}) });
  log(store, "execute", `You wrote to ${person.displayName} on ${channel}`);
  const open = store.loops.find((l) => l.personId === person.id && l.state === "ready" && l.triggerType === "inbound_push");
  if (open && !artifactsOf(store, open).some((x) => !x.executedAt)) {
    open.state = "dismissed";
    open.updatedAt = now(store);
  }
}

export function never(store: Store, loop: Loop, person: Person, matchType: "sender" | "domain") {
  const email = person.identifiers.emails[0];
  const pattern =
    matchType === "domain" && email ? email.split("@")[1] : (email ?? person.identifiers.phones[0] ?? person.identifiers.whatsapp?.[0] ?? person.identifiers.linkedin[0] ?? person.displayName);
  const plain = matchType === "domain" ? `Never surface anything from ${pattern}` : `Never surface messages from ${person.displayName}`;
  store.neverRules.unshift({ id: id("never"), scope: person.scope, matchType, pattern, plainEnglish: plain, createdAt: now(store) });
  store.precedents.unshift({
    id: id("prec"),
    scope: person.scope,
    source: "never_rule",
    domain: "triage",
    ruleKey: `never_${pattern}`,
    situation: loop.summary,
    userDecision: "Never",
    extractedRule: plain,
    createdAt: now(store),
  });
  loop.state = "dismissed";
  log(store, "never_drop", plain);
}

export function clarify(store: Store, loop: Loop, person: Person, answer: string) {
  const hint = loop.clarifyOptions?.[answer];
  if (!hint) throw new Error("Unknown answer");
  let learned: string | null = null;
  if (hint.learn) learned = learnFromClarify(store, person, loop.clarify?.question ?? "", answer, hint.learn)?.instruction ?? null;
  loop.clarify = undefined;
  loop.clarifyOptions = undefined;
  prepLoop(store, loop, person, hint);
  return { learned };
}

export function flipScope(store: Store, person: Person) {
  person.scope = person.scope === "work" ? "personal" : "work";
  person.scopeBy = "you";
  log(store, "guard_block", `${person.displayName} is now ${person.scope}`);
  for (const loop of store.loops.filter((l) => l.personId === person.id && (l.state === "ready" || l.state === "needs_clarify"))) {
    if (person.scope === "personal") {
      store.artifacts = store.artifacts.filter((a) => !(a.loopId === loop.id && a.kind === "crm_update" && !a.executedAt));
    } else if (person.identifiers.emails.length && !artifactsOf(store, loop).some((a) => a.kind === "crm_update")) {
      const recordId = person.crmRecordId ?? id("attio");
      addArtifact(store, loop, person, {
        kind: "crm_update",
        payload: {
          crm: "attio",
          recordId,
          recordName: person.displayName,
          changes: [
            { field: "Email", from: null, to: person.identifiers.emails[0] ?? "-" },
            { field: "Company", from: null, to: person.company ?? "-" },
          ],
        },
      });
    }
    for (const a of artifactsOf(store, loop)) applyLenses(store, person, a);
  }
}

export function snooze(store: Store, person: Person) {
  person.snoozedUntil = now(store) + 86_400_000;
  log(store, "timer", `Snoozed ${person.displayName} until tomorrow`);
}

export function archive(store: Store, person: Person) {
  person.archivedAt = now(store);
  person.snoozedUntil = undefined;
  for (const loop of store.loops) {
    if (loop.personId !== person.id || !ACTIVE_STATES.includes(loop.state)) continue;
    loop.state = "dismissed";
    loop.updatedAt = now(store);
  }
  log(store, "never_drop", `Archived ${person.displayName}`);
}

export function markRead(store: Store, person: Person) {
  person.readAt = now(store);
}

const HANDOFF_PREP_MS = 1400;

export function handoffChannel(store: Store, person: Person): OwnChannel {
  if (person.app) return person.app;
  const last = store.signals
    .filter((s) => s.personId === person.id && OWN_CHANNELS.includes(s.channel as OwnChannel))
    .sort((a, b) => b.occurredAt - a.occurredAt)[0];
  if (last) return last.channel as OwnChannel;
  const i = person.identifiers;
  // WhatsApp people are known by phone, by hidden-number id, or are a WhatsApp group.
  const whatsapp = i.phones.length || i.whatsapp?.length || i.groups?.some((g) => g.startsWith("whatsapp-"));
  return i.emails.length ? "gmail" : whatsapp ? "whatsapp" : i.slack?.length || i.groups?.some((g) => g.startsWith("slack-")) ? "slack" : "linkedin";
}

function draftFromInstruction(person: Person, instruction: string, email: boolean): string {
  const said = instruction
    .trim()
    .replace(/^(please\s+)?(tell|ask|let)\s+(him|her|them|\w+)\s+(know\s+)?(that\s+)?/i, "")
    .replace(/^(reply|say|write)\s+(that\s+)?/i, "")
    .replace(/[.!]*$/, ".");
  const line = said.charAt(0).toUpperCase() + said.slice(1);
  return `Hi ${first(person)},\n\n${line}${email ? "\n\nBest,\nErik" : ""}`;
}

const KIND_OF: Record<OwnChannel, ArtifactKind> = { gmail: "reply_email", whatsapp: "reply_whatsapp", linkedin: "reply_linkedin", slack: "reply_slack" };
export const OWN_CHANNELS = Object.keys(KIND_OF) as OwnChannel[];
const OWN_NAME: Record<OwnChannel, string> = { gmail: "email", whatsapp: "WhatsApp", linkedin: "LinkedIn", slack: "Slack" };

export function channelOfKind(kind: ArtifactKind): OwnChannel {
  return OWN_CHANNELS.find((c) => KIND_OF[c] === kind) ?? "gmail";
}

function kindOf(channel: OwnChannel): ArtifactKind {
  return KIND_OF[channel];
}

/** One conversation, one app: a Slack chat is answered on Slack (the person's other apps are chats of their own). */
function onItsApp(person: Person, channel: OwnChannel) {
  if (person.app && channel !== person.app) throw new Error(`This conversation with ${person.displayName} is on ${OWN_NAME[person.app]}`);
}

export function idOn(person: Person, channel: OwnChannel): string | undefined {
  const i = person.identifiers;
  return channel === "gmail" ? i.emails[0] : channel === "whatsapp" ? (i.phones[0] ?? i.whatsapp?.[0] ?? i.groups?.find((g) => g.startsWith("whatsapp-"))) : channel === "linkedin" ? (i.linkedin[0] ?? i.groups?.find((g) => g.startsWith("linkedin-"))) : (i.slack?.[0] ?? i.groups?.find((g) => g.startsWith("slack-")));
}

function lastSubjectOf(store: Store, person: Person) {
  return store.signals.filter((s) => s.personId === person.id && s.channel === "gmail" && s.subject).sort((a, b) => b.occurredAt - a.occurredAt)[0]?.subject;
}

function addressOn(person: Person, channel: OwnChannel): string {
  return idOn(person, channel) ?? person.displayName;
}

function withWhy(a: Artifact | null, why: WhyItem[] | undefined, lensId?: string, store?: Store) {
  if (!a) return;
  a.why = why;
  if (lensId && store && !a.learnedCitation) {
    const lens = store.lenses.find((l) => l.id === lensId);
    if (lens) {
      a.learnedCitation = `${lens.title} · ${lens.sourceLabel}`;
      a.citedLensId = lens.id;
    }
  }
}


export const DRAFTS_PER_DAY = 40;

export async function autoDraft(store: Store, loop: Loop, person: Person, instruction = REPLY_INSTRUCTION) {
  const channel = handoffChannel(store, person);
  if ((channel === "gmail" && !inGmail(person)) || loop.drafting) return;
  if (!person.sample && (store.owner.plain || !useQuota(store, "drafts", DRAFTS_PER_DAY))) return;
  loop.drafting = true;
  const d = await draftWithContext(store, person, instruction, channel).finally(() => {
    loop.drafting = undefined;
  });
  if (!d || loop.state !== "ready" || artifactsOf(store, loop).length) return;
  const subject = channel === "gmail" ? replySubject(gmailThreadFor(store, addressOn(person, channel), person.account)?.subject ?? lastSubjectOf(store, person)) : undefined;
  const a = addArtifact(store, loop, person, { kind: kindOf(channel), payload: { to: addressOn(person, channel), subject, body: d.body }, shadowPatternKey: person.sample ? undefined : "chat_reply" });
  withWhy(a, d.why, d.citedLensId, store);
  loop.updatedAt = now(store);
  log(store, "execute", `Drafted a reply for ${person.displayName}`);
}

export async function draftNow(store: Store, person: Person, done: () => void) {
  const loop = store.loops.find((l) => l.personId === person.id && l.state === "ready");
  if (!loop) return handOff(store, person, "Reply to their latest message");
  if (artifactsOf(store, loop).length || loop.drafting) return;
  void autoDraft(store, loop, person, followupInstruction(store, loop))
    .catch((err: unknown) => log(store, "guard_block", `Draft for ${person.displayName} failed: ${err instanceof Error ? err.message : String(err)}`))
    .finally(done);
}

export function followupInstruction(store: Store, loop: Loop): string {
  const f = openFollowups(store, loop.personId).find((x) => x.surfacedLoopId === loop.id);
  if (!f) return KIND_INSTRUCTION[store.people.find((p) => p.id === loop.personId)?.judgment?.kind ?? ""] ?? REPLY_INSTRUCTION;
  return f.kind === "promise"
    ? `Follow through on this promise ${store.owner.name || "the owner"} made: ${f.title}. They wrote: "${f.quote}". Write the message that delivers it or gives a short honest update; use [gap] for a link or file they must add.`
    : `${store.owner.name || "The owner"} asked "${f.quote}" and got no answer. Write a short, friendly nudge.`;
}

export async function retarget(store: Store, loop: Loop, person: Person, artifactId: string, channel: OwnChannel) {
  const a = artifactsOf(store, loop).find((x) => x.id === artifactId && isMessage(x) && !x.executedAt);
  if (!a) throw new Error("Draft not found");
  const from = channelOfKind(a.kind);
  if (from === channel) return a;
  onItsApp(person, channel);
  const to = idOn(person, channel);
  if (!to) throw new Error(`No ${channel} address for ${person.displayName}`);
  const text = (a.payload as MessagePayload).body;
  const lastSubject = store.signals.filter((s) => s.personId === person.id && s.channel === "gmail" && s.subject).sort((x, y) => y.occurredAt - x.occurredAt)[0]?.subject;
  const rewritten = (await complete(
    `Rewrite this message from ${store.owner.name || "the owner"} to ${person.displayName} for ${channel === "gmail" ? "email" : channel === "whatsapp" ? "WhatsApp" : "LinkedIn"}. Keep the language, content and voice. ${channel === "gmail" ? `Email: a greeting line, short paragraphs, end with 'Best,' and '${store.owner.name || "me"}' on the next line.` : "Chat: short, no greeting line unless the draft had one, no sign-off."} Return only the message.`,
    text,
    800,
  )) ?? adaptForChannel(text, channel, first(person), store.owner.name);
  const payload: MessagePayload = { to, subject: channel === "gmail" ? (lastSubject ? (lastSubject.startsWith("Re:") ? lastSubject : `Re: ${lastSubject}`) : "Quick follow-up") : undefined, body: rewritten };
  a.kind = kindOf(channel);
  a.primaryActionLabel = labelFor(a.kind, person);
  a.draftPayload = payload;
  a.payload = payload;
  a.finalPayload = undefined;
  applyLenses(store, person, a);
  loop.updatedAt = now(store);
  return a;
}

export function adaptForChannel(text: string, channel: OwnChannel, firstName: string, me = "Erik"): string {
  const core = text
    .replace(/\n\n(Best|Cheers|Thanks|Best regards|Kind regards|Liebe Grüsse|Liebe Grüße|LG|Gruss|Grüsse),?\n[^\n]+\s*$/i, "")
    .replace(/^(Hi|Hey|Hallo|Hoi|Dear|Lieber|Liebe)\s+[^\n,]+,?\n\n/i, "")
    .trim();
  if (channel === "gmail") return `Hi ${firstName},\n\n${core}\n\nBest,\n${me}`;
  return core;
}

export async function handOff(store: Store, person: Person, instruction: string) {
  if (!instruction.trim()) throw new Error("Say what Imprint should do");
  const existing = store.loops.find((l) => l.personId === person.id && ACTIVE_STATES.includes(l.state));
  const msg = existing && artifactsOf(store, existing).find((a) => isMessage(a) && !a.executedAt);
  if (existing && msg) {
    const next = await rewrite(msg.kind, msg.payload, instruction);
    if (next) msg.payload = next;
    existing.handoff = { instruction, at: now(store) };
    existing.updatedAt = now(store);
    return;
  }
  const loop: Loop = existing ?? {
    id: id("loop"),
    personId: person.id,
    state: "prepping",
    triggerType: "manual_pull",
    summary: instruction,
    priorityScore: 0.7,
    createdAt: now(store),
    updatedAt: now(store),
  };
  if (!existing) store.loops.push(loop);
  assertSingleActiveLoop(store, person.id);
  loop.state = "prepping";
  loop.summary = instruction.charAt(0).toUpperCase() + instruction.slice(1);
  loop.handoff = { instruction, at: now(store) };
  person.archivedAt = undefined;
  person.snoozedUntil = undefined;
  const channel = handoffChannel(store, person);
  const email = channel === "gmail";
  const to = idOn(person, channel);
  const lastSubject = store.signals.filter((s) => s.personId === person.id && s.channel === "gmail" && s.subject).sort((a, b) => b.occurredAt - a.occurredAt)[0]?.subject;
  const d = await draftWithContext(store, person, instruction, channel);
  const body = d?.body ?? draftFromInstruction(person, instruction, email);
  const kind = kindOf(channel);
  loop.handoff.readyAt = Date.now() + HANDOFF_PREP_MS;
  loop.handoff.draft = { kind, payload: { to: to ?? person.displayName, subject: email && lastSubject ? (lastSubject.startsWith("Re:") ? lastSubject : `Re: ${lastSubject}`) : undefined, body }, why: d?.why, citedLensId: d?.citedLensId };
  setTimeout(() => finishHandoff(store, loop), HANDOFF_PREP_MS);
}

function finishHandoff(store: Store, loop: Loop) {
  const draft = loop.handoff?.draft;
  const person = store.people.find((p) => p.id === loop.personId);
  if (loop.state !== "prepping" || !draft || !person) return;
  withWhy(addArtifact(store, loop, person, draft), draft.why, draft.citedLensId, store);
  loop.handoff = { instruction: loop.handoff!.instruction, at: loop.handoff!.at };
  loop.state = "ready";
  loop.updatedAt = now(store);
  log(store, "execute", `Drafted what you asked for ${person.displayName}`);
}

export function settleHandoffs(store: Store) {
  for (const l of store.loops) if (l.state === "prepping" && l.handoff?.readyAt && l.handoff.readyAt <= Date.now()) finishHandoff(store, l);
}

export function takeBack(store: Store, person: Person) {
  const loop = store.loops.find((l) => l.personId === person.id && ACTIVE_STATES.includes(l.state) && l.handoff);
  if (!loop) return;
  loop.state = "dismissed";
  loop.updatedAt = now(store);
  store.artifacts = store.artifacts.filter((a) => a.loopId !== loop.id || !!a.executedAt);
}

export function undoReceipt(store: Store, receiptId: string) {
  const r = store.receipts.find((x) => x.id === receiptId);
  if (!r || r.undone) return;
  const a = store.artifacts.find((x) => x.id === r.artifactId);
  const person = store.people.find((p) => p.id === r.personId);
  const loop = store.loops.find((l) => l.id === r.loopId);
  if (!a || !person || !loop) return;
  if (a.kind === "crm_update" && a.undoPayload) attio.restore(store, person, a.undoPayload as CrmRecord);
  r.undone = true;
  a.executedAt = undefined;
  a.finalPayload = undefined;
  a.idempotencyKey = id("idem");
  if (loop.state === "handled_silent") loop.state = a.kind === "archive_cold_pitch" ? "dismissed" : "ready";
  log(store, "execute", `Undone: ${r.text}`);
}

export function runTimers(store: Store) {
  const t = now(store);
  for (const p of store.people) if (p.snoozedUntil && p.snoozedUntil <= t) p.snoozedUntil = undefined;
  for (const loop of store.loops) {
    if (loop.state !== "waiting_on" || !loop.waitingNudgeAt || loop.waitingNudgeAt > t) continue;
    const person = store.people.find((p) => p.id === loop.personId);
    if (!person) continue;
    if (store.loops.some((l) => l.personId === person.id && l.id !== loop.id && ["prepping", "needs_clarify", "ready", "executing"].includes(l.state))) continue;
    loop.waitingNudgeAt = undefined;
    loop.state = "ready";
    loop.triggerType = "outbound_silence";
    loop.summary = `${first(person)} went quiet. Nudge ready`;
    loop.decayLabel = "Silent 3 days";
    loop.priorityScore = 0.6;
    loop.waitingLabel = undefined;
    if (loop.nudge) addArtifact(store, loop, person, loop.nudge);
    log(store, "timer", `Outbound silence: nudge drafted for ${person.displayName}`);
  }
}

const DAY_RE = new RegExp(`\\b(${WEEKDAYS.join("|")}|tomorrow)\\b`, "gi");

export function ruleRewrite(text: string, instruction: string): string | null {
  const i = instruction.toLowerCase();
  let out = text;
  const day = i.match(/(?:push|move|shift|make) (?:it |this )?to (\w+)/);
  if (day && [...WEEKDAYS, "tomorrow"].includes(day[1])) {
    const d = day[1] === "tomorrow" ? "tomorrow" : day[1][0].toUpperCase() + day[1].slice(1);
    out = out.replace(new RegExp(`\\b(${WEEKDAYS.join("|")}) or (${WEEKDAYS.join("|")})\\b`, "gi"), d).replace(DAY_RE, d);
  }
  if (/(drop|remove|no|cut|without)\b.*discount/.test(i)) out = mapSentences(out, (s) => !DISCOUNT.test(s));
  if (/flat( fee)?/.test(i))
    out = out.replace(/â¬\s?([\d,]+)\s?(?:\/|per )hour\s*\((?:approx\.|about|~)\s*(\d+)\s*hours?\)/gi, (_m, r: string, h: string) => `â¬${(Number(r.replace(/,/g, "")) * Number(h)).toLocaleString("en-US")} flat`);
  if (/short(er|en)|tighter|brief/.test(i)) {
    const paras = out.split("\n\n");
    out = paras.map((p, n) => (n === paras.length - 1 ? p : p.split(/(?<=[.!?])\s+/).slice(0, 1).join(" "))).join("\n\n");
  }
  const add = instruction.match(/^(?:and )?(?:add|mention|say)\s+(?:that\s+)?(.+)$/i);
  if (add) {
    const line = add[1].trim().replace(/[.!]?$/, ".");
    const sentence = line[0].toUpperCase() + line.slice(1);
    out = /\n\nBest,\nErik$/.test(out) ? out.replace(/\n\nBest,\nErik$/, ` ${sentence}\n\nBest,\nErik`) : `${out} ${sentence}`;
  }
  return out === text ? null : out;
}

async function modelRewrite(text: string, instruction: string): Promise<string | null> {
  return complete("Rewrite the draft following the instruction. Keep the author's voice and sign-off. Return only the rewritten draft.", `Instruction: ${instruction}\n\nDraft:\n${text}`, 1200);
}

export async function rewrite(kind: ArtifactKind, payload: Payload, instruction: string): Promise<Payload | null> {
  const text = textOf(kind, payload);
  const next = ruleRewrite(text, instruction) ?? (await modelRewrite(text, instruction));
  return next ? withText(kind, payload, next) : null;
}

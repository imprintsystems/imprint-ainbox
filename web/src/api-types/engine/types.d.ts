import type { SignalKey } from "./importance";
import type { Judgment } from "./judgments";
export type Scope = "work" | "personal";
export type Channel = "gmail" | "whatsapp" | "linkedin" | "slack" | "granola" | "gcal" | "attio";
export type Role = "investor" | "founder" | "gtm";
export type Direction = "inbound" | "outbound" | "meeting";
export type LoopState = "ingesting" | "prepping" | "needs_clarify" | "ready" | "executing" | "waiting_on" | "handled_silent" | "dismissed";
export type TriggerType = "inbound_push" | "granola_promise" | "outbound_silence" | "manual_pull" | "followup_due";
export type Domain = "pricing" | "tone" | "scheduling" | "crm" | "offer_structure" | "triage";
export declare const ACTIVE_STATES: LoopState[];
export interface Identifiers {
    emails: string[];
    phones: string[];
    linkedin: string[];
    names: string[];
    slack?: string[];
    /** WhatsApp contacts WhatsApp hides the number of ("whatsapp-lid-<n>"): their only stable id. */
    whatsapp?: string[];
    /** Group chats ("whatsapp-group-<room>", "linkedin-group-<room>"): never matched to a person. */
    groups?: string[];
}
export interface Person {
    id: string;
    displayName: string;
    /** Their photo (a DM's contact, a group's own picture): "mxc://..." (WhatsApp, LinkedIn) or Slack's URL. */
    avatar?: string;
    /** WhatsApp: the name they set for themselves, shown "~Alias" when displayName is only their number. */
    alias?: string;
    company?: string;
    role?: string;
    scope: Scope;
    crmRecordId: string | null;
    identifiers: Identifiers;
    vipScore: number;
    hue: number;
    readAt?: number;
    archivedAt?: number;
    /**
     * "Not watched": no AI on this conversation (no model sorting, automatic drafts, promises, facts, learned
     * rules or labels; hidden from /mcp); patterns only, and the owner's own Draft press. "off" / "on" is the
     * owner's choice; without one, a chat muted on WhatsApp is not watched (mutedRemote). engine/watch.ts.
     */
    watch?: "on" | "off";
    /** Muted in the app itself (WhatsApp), as the bridge reports it. */
    mutedRemote?: boolean;
    snoozedUntil?: number;
    sample?: boolean;
    importance?: "important" | "other";
    memory?: {
        facts: string[];
        at: number;
    };
    /** A group chat shown as one row; its messages carry their author. */
    group?: boolean;
    /** The owner's Gmail account this person writes to (Gmail people only): one person per account, linked by email (engine/links.ts). */
    account?: string;
    /**
     * The app this conversation is on: one person per app, so a Gmail thread and a Slack DM with the same
     * someone stay two conversations, linked (engine/links.ts). Unset for people only met in Calendar or
     * Granola so far: the first app that writes claims them.
     */
    app?: "gmail" | "whatsapp" | "linkedin" | "slack";
    scopeBy?: "you" | "memory" | "judged";
    judgment?: Judgment;
    /** Labels the owner put on this chat (their own labels' ids, or a built-in label's key). */
    labels?: string[];
    /** Built-in labels the owner took off this chat; Imprint does not put them back. */
    labelsOff?: string[];
}
/** A label the owner made. Built-in labels (labels.ts, SYSTEM_LABELS) are not stored. */
export interface UserLabel {
    id: string;
    name: string;
    createdAt: number;
}
/** What a list shows: every condition given must hold. */
export interface ChatFilter {
    labels?: string[];
    channels?: Channel[];
    unread?: boolean;
    needsReply?: boolean;
    /** Only the conversations that are not watched (no AI). */
    notWatched?: boolean;
    q?: string;
}
export interface SavedFilter {
    id: string;
    name: string;
    filter: ChatFilter;
    createdAt: number;
}
export interface MessagePayload {
    to: string;
    subject?: string;
    body: string;
    /** WhatsApp: the message this one answers (its externalId, "matrix-<event id>"), sent as a quoted reply. */
    replyTo?: string;
}
export interface CrmChange {
    field: string;
    from: string | null;
    to: string;
}
export interface CrmPayload {
    crm: "attio";
    recordId: string;
    recordName: string;
    changes: CrmChange[];
    note?: string;
}
export interface OfferPayload {
    title: string;
    docMd: string;
}
export interface BriefPayload {
    meetingAt: number;
    title: string;
    bullets: string[];
}
export interface ArchivePayload {
    subject: string;
}
export type ArtifactKind = "reply_email" | "reply_whatsapp" | "reply_linkedin" | "reply_slack" | "crm_update" | "offer_doc" | "meeting_brief" | "archive_cold_pitch";
export type Payload = MessagePayload | CrmPayload | OfferPayload | BriefPayload | ArchivePayload;
export interface Artifact {
    id: string;
    loopId: string;
    kind: ArtifactKind;
    primaryActionLabel: string;
    draftPayload: Payload;
    payload: Payload;
    finalPayload?: Payload;
    learnedCitation?: string;
    citedLensId?: string;
    requiresGate2: boolean;
    idempotencyKey: string;
    executedAt?: number;
    undoPayload?: unknown;
    shadowPatternKey?: string;
    why?: WhyItem[];
}
export interface WhyItem {
    kind: "chat" | "style" | "rule" | "fact" | "followup";
    label: string;
    detail?: string;
    lensId?: string;
}
export interface ClarifyQuestion {
    question: string;
    pills: string[];
}
export interface Loop {
    id: string;
    personId: string;
    state: LoopState;
    triggerType: TriggerType;
    summary: string;
    decayLabel?: string;
    decayAt?: number;
    waitingNudgeAt?: number;
    waitingLabel?: string;
    priorityScore: number;
    clarify?: ClarifyQuestion;
    clarifyOptions?: Record<string, PrepHint>;
    nudge?: DraftSpec;
    offerContext?: OfferContext;
    offerUnlockPrompt?: boolean;
    graduationOffer?: {
        patternKey: string;
        text: string;
    };
    drafting?: boolean;
    handoff?: {
        instruction: string;
        at: number;
        readyAt?: number;
        draft?: {
            kind: ArtifactKind;
            payload: MessagePayload;
            why?: WhyItem[];
            citedLensId?: string;
        };
    };
    createdAt: number;
    updatedAt: number;
}
export interface OfferContext {
    client: string;
    scope: string[];
    hours: number;
    hourlyRate: number;
    deadline: string;
}
export interface Signal {
    id: string;
    personId: string;
    loopId?: string;
    channel: Channel;
    direction: Direction;
    externalId: string;
    occurredAt: number;
    rawText: string;
    subject?: string;
    /** Group messages: who wrote it, and their chat-app id (to fix the name when it is learned later). */
    author?: string;
    authorId?: string;
    /** Group messages: mentions the owner or replies to the owner's message. */
    toYou?: boolean;
    /** Photos, videos, voice messages and files that came with it. */
    media?: Attachment[];
    /** rawText only names the media ("📷 Photo"): there was no caption, the page shows the media alone. */
    mediaText?: boolean;
    /** The message it quotes (chats): that message's externalId. */
    replyTo?: string;
    /** WhatsApp, LinkedIn: the reactions on it, as the app has them (matrix/reactions.ts). */
    reactions?: Reaction[];
}
/** One person's emoji on a message. The owner keeps at most one per message, as in WhatsApp. */
export interface Reaction {
    key: string;
    /** The reaction's own Matrix event: what a removal names, and what takes the owner's back. */
    eventId: string;
    own?: boolean;
    /** Who reacted (their name in the chat), and their chat-app id: one reaction per person and emoji. */
    author?: string;
    authorId?: string;
}
/**
 * A file that came with a message. `src` says where its bytes are, read through GET /api/media:
 * "mxc://<server>/<id>" (WhatsApp, LinkedIn: the inbox's Matrix server) or "mail:<account>/<message id>/<part>"
 * (email, read from the mailbox when opened). Slack files have none: reading them needs files:read.
 */
export interface Attachment {
    kind: "image" | "video" | "audio" | "file";
    name?: string;
    mime?: string;
    size?: number;
    w?: number;
    h?: number;
    /** A voice message (WhatsApp), not a music file. */
    voice?: boolean;
    /** A sticker: shown small, without a bubble. */
    sticker?: boolean;
    src?: string;
}
export interface Precedent {
    id: string;
    scope: Scope;
    source: "edit_diff" | "never_rule" | "shadow_diff" | "offer_pair" | "clarify_answer";
    domain: Domain;
    ruleKey: string;
    situation: string;
    originalDraft?: string;
    userDecision: string;
    extractedRule: string;
    createdAt: number;
}
export type TransformKey = "no_unprompted_discount" | "flat_fee" | "sign_off_best_erik" | "short_reply" | "no_signoff";
export interface Lens {
    id: string;
    scope: Scope;
    domain: Domain;
    ruleKey: string;
    title: string;
    instruction: string;
    sourceLabel: string;
    confidence: number;
    shareableWithTeam: boolean;
    active: boolean;
    transform?: TransformKey;
    updatedAt: number;
    sample?: boolean;
    origin?: {
        person: string;
        channel?: Channel;
        before: string;
        after: string;
        at: number;
        savedToImprint?: boolean;
    };
}
export interface NeverRule {
    id: string;
    scope: Scope;
    matchType: "sender" | "domain" | "channel_topic" | "action_pattern";
    pattern: string;
    plainEnglish: string;
    createdAt: number;
}
export interface ShadowPattern {
    id: string;
    scope: Scope;
    patternKey: string;
    label: string;
    reversible: boolean;
    consecutiveMatches: number;
    graduatedZeroTouch: boolean;
    userExplicitlyEnabledOutward: boolean;
    offerPending: boolean;
    lastEvaluatedAt?: number;
    sample?: boolean;
}
export interface Followup {
    id: string;
    personId: string;
    kind: "promise" | "waiting";
    title: string;
    quote: string;
    signalId: string;
    saidAt: number;
    dueAt: number;
    doneAt?: number;
    surfacedLoopId?: string;
}
export interface ShadowPrediction {
    id: string;
    patternId: string;
    personId: string;
    predictedPayload: Payload;
    actualPayload?: Payload;
    matched?: boolean;
    createdAt: number;
}
export interface ExampleArtifact {
    id: string;
    kind: "offer_proposal";
    title: string;
    extractedText: string;
    styleNotes: string[];
    createdAt: number;
}
export interface Receipt {
    id: string;
    loopId: string;
    personId: string;
    artifactId: string;
    patternKey: string;
    text: string;
    at: number;
    undone: boolean;
}
export interface ConnectedAccount {
    provider: "gmail" | "gcal" | "granola" | "whatsapp" | "linkedin" | "slack" | "attio" | "gdrive";
    via?: "google" | "granola_api" | "beeper_server" | "matrix" | "attio_oauth";
    status: "active" | "not_connected";
    detail: string;
}
export type DebugKind = "ingest" | "dedupe" | "triage_drop" | "never_drop" | "precedent" | "lens" | "shadow_score" | "graduation" | "guard_block" | "execute" | "timer" | "settings";
export interface DebugEvent {
    at: number;
    kind: DebugKind;
    text: string;
}
export interface CrmRecord {
    id: string;
    name: string;
    fields: Record<string, string>;
    notes: string[];
}
export interface OutboxItem {
    at: number;
    channel: Channel;
    to: string;
    summary: string;
    dryRun: boolean;
}
export interface DraftSpec {
    kind: ArtifactKind;
    payload: Payload;
    shadowPatternKey?: string;
}
export interface PrepHint {
    trigger: TriggerType;
    summary: string;
    decayLabel?: string;
    decayInMin?: number;
    priority: number;
    drafts: DraftSpec[];
    clarify?: ClarifyQuestion & {
        resolutions: Record<string, PrepHint>;
    };
    offerContext?: OfferContext;
    waitingDays?: number;
    waitingLabel?: string;
    learn?: {
        title: string;
        instruction: string;
    };
    nudge?: DraftSpec;
}
export interface RawSignal {
    channel: Channel;
    /** Gmail: which of the owner's accounts the message is in. */
    account?: string;
    direction: Direction;
    externalId: string;
    occurredAt: number;
    text: string;
    subject?: string;
    from: {
        name?: string;
        email?: string;
        phone?: string;
        linkedin?: string;
        slack?: string;
        whatsapp?: string;
        group?: string;
        company?: string;
    };
    author?: string;
    authorId?: string;
    toYou?: boolean;
    media?: Attachment[];
    /** text only names the media (no caption). */
    mediaText?: boolean;
    replyTo?: string;
    /** Older than the 14 days Imprint works on: kept for the chat's history, no card, no sorting. */
    history?: boolean;
    prep?: PrepHint;
}
export interface Owner {
    name: string;
    email: string;
    company: string;
    profileMd: string;
    role?: Role;
    plain?: boolean;
}
/**
 * A Gmail send the owner pressed: held SEND_DELAY_MS (engine/sending.ts) so it can be undone, then
 * SMTP (mail/drafts.ts). Interrupted (restart) or refused by the server: failed, and the mail stays in Drafts.
 */
export interface GmailSend {
    id: string;
    personId: string;
    /** The card it came from; absent when written in the composer. */
    loopId?: string;
    artifactId: string;
    account: string;
    draftId: string;
    to: string;
    subject?: string;
    body: string;
    pressedAt: number;
    sendAt: number;
    state: "pending" | "sending" | "sent" | "cancelled" | "failed";
    error?: string;
    sentAt?: number;
}
/** The thread to reply on, per (account, counterpart): store.gmailThreads key "<account> <their address>". */
export interface GmailThread {
    /** Which of the owner's Gmail accounts the thread is in (drafts are saved there, from that address). */
    account?: string;
    /** Last message of the thread, to pick the latest thread when a person writes to several accounts. */
    lastAt?: number;
    threadId: string;
    messageId?: string;
    references?: string;
    subject: string;
    draftId?: string;
}
export interface Store {
    clockOffsetMs: number;
    onboarded: boolean;
    owner: Owner;
    people: Person[];
    loops: Loop[];
    signals: Signal[];
    artifacts: Artifact[];
    precedents: Precedent[];
    lenses: Lens[];
    neverRules: NeverRule[];
    shadowPatterns: ShadowPattern[];
    shadowPredictions: ShadowPrediction[];
    examples: ExampleArtifact[];
    receipts: Receipt[];
    accounts: ConnectedAccount[];
    crm: Record<string, CrmRecord>;
    outbox: OutboxItem[];
    debug: DebugEvent[];
    simulationsRun: string[];
    chatRoutes?: Record<string, string>;
    /** Photos of the people writing in group chats, by their chat-app id (Signal.authorId): see Person.avatar. */
    avatars?: Record<string, string>;
    /** WhatsApp group authors known only by their number: the name they set for themselves, by Signal.authorId. */
    aliases?: Record<string, string>;
    gmailThreads?: Record<string, GmailThread>;
    gmailSends?: GmailSend[];
    /** 1 once Gmail people from before several accounts were given the first account. */
    gmailPeopleV?: number;
    /** 1: people who were one person across apps are split into one per app (engine/apps.ts). */
    appsV?: number;
    followups?: Followup[];
    scannedChats?: Record<string, string>;
    sample?: {
        on: boolean;
        crm: string[];
        ids: string[];
    };
    importanceLearned?: Partial<Record<SignalKey, number>>;
    importanceV?: number;
    usage?: {
        day: string;
        judged: number;
        drafts: number;
    };
    labels?: UserLabel[];
    savedFilters?: SavedFilter[];
}

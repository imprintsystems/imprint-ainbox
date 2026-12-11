export interface GmailAccountRow {
    email: string;
    refreshToken: string;
    connectedAt: number;
    /** Gmail's change checkpoint: history.list starts here. */
    historyId?: string;
    /** Deep import: next messages.list page (newest first); "" once done. */
    importPage?: string;
    importDone: boolean;
    imported: number;
    /** messagesTotal from Gmail's profile, for progress. */
    total?: number;
    lastSyncAt?: number;
    error?: string;
    expired: boolean;
    /** Permissions Google granted at the last connect (space-separated). Older rows: unknown. */
    scopes?: string;
}
export interface StoredMessage {
    account: string;
    id: string;
    threadId: string;
    at: number;
    from: string;
    fromName?: string;
    to: string[];
    cc: string[];
    subject: string;
    labels: string[];
    snippet: string;
    text: string;
    messageId?: string;
    /** Why it is not a conversation ("Mailing list", "Promotions", ...), null for real mail. */
    bulk: string | null;
}
/** The tables need DATA_DIR; without it (unit tests of other parts) there is no Gmail at all. */
export declare const gmailDbAvailable: () => boolean;
/** The database with the Gmail tables created (db/labels-db.ts uses it too). */
export declare function gmailDb(): import("node:sqlite").DatabaseSync;
/** The single-account gmail.json of before becomes the first row, then the file is removed. */
export declare function migrateTokenFile(): void;
export declare function listAccounts(): GmailAccountRow[];
export declare function getAccount(email: string): GmailAccountRow | null;
/** Connecting an account again keeps its sync position and imported mail, with the new token. */
export declare function upsertAccount(email: string, refreshToken: string, connectedAt?: number, scopes?: string): void;
export declare function removeAccount(email: string): void;
type SyncPatch = Partial<Pick<GmailAccountRow, "historyId" | "importPage" | "importDone" | "imported" | "total" | "lastSyncAt" | "error" | "expired">>;
export declare function updateSync(email: string, patch: SyncPatch): void;
export declare function saveMessages(rows: StoredMessage[]): number;
/** Which of these ids are already stored (the import skips them). */
export declare function knownIds(account: string, ids: string[]): Set<string>;
/** Tests: start every account's sync and import from scratch (accounts and tokens stay). */
export declare function resetSyncForTests(): void;
export declare function setLabels(account: string, id: string, labels: string[]): void;
export declare function deleteMessage(account: string, id: string): void;
export declare function countMessages(account: string): number;
export type MessageSql = {
    account: string;
    id: string;
    thread_id: string;
    at: number;
    from_addr: string;
    from_name: string | null;
    to_addrs: string;
    cc_addrs: string;
    subject: string;
    labels: string;
    snippet: string;
    text: string;
    message_id: string | null;
    bulk: string | null;
};
export declare const toStoredRow: (r: MessageSql) => StoredMessage;
export declare function threadMessages(account: string, threadId: string): StoredMessage[];
export interface NewsletterSender {
    account: string;
    email: string;
    name?: string;
    count: number;
    lastAt: number;
    subject: string;
    reason: string;
}
/** Bulk mail grouped by sender, most recent sender first; `before` pages on the sender's last mail. */
export declare function newsletterSenders(own: string[], before?: number, limit?: number): NewsletterSender[];
export interface MailItem {
    id: string;
    threadId: string;
    at: number;
    subject: string;
    text: string;
    snippet: string;
    direction: "inbound" | "outbound";
}
/** One sender's bulk mail in one account, newest first. */
export declare function senderMail(account: string, from: string, before?: number, limit?: number): MailItem[];
/**
 * The conversation with these addresses in one account before `before`, newest first: mail from them,
 * or to or CC them (exact addresses), without bulk mail and drafts.
 */
export declare function earlierMail(account: string, addresses: string[], own: string[], before: number, limit?: number): MailItem[];
export {};

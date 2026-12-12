import type { Tls } from "@/mail/autoconfig";
import type { Attachment } from "@/engine/types";
import { type MailAttachment } from "@/mail/parse";
export interface ServerRow {
    host: string;
    port: number;
    tls: Tls;
}
export interface MailAccount {
    email: string;
    /** The name on mail sent from this account. */
    name: string;
    /** gmail: labels, threads and categories over IMAP (X-GM-EXT-1). */
    provider: "gmail" | "imap";
    /** password: the account's password or app password. google: a Google sign-in (refresh token). */
    auth: "password" | "google";
    username: string;
    /** The password, or Google's refresh token. Stored unencrypted, like the rest of the data folder. */
    secret: string;
    imap: ServerRow;
    smtp: ServerRow;
    connectedAt: number;
    /** Google sign-in: the permissions granted. */
    scopes?: string;
    lastSyncAt?: number;
    error?: string;
    /** The server refused the password or sign-in: the owner has to enter it again. */
    expired: boolean;
    importDone: boolean;
    imported: number;
    /** Messages in the folders read, for progress. */
    total?: number;
}
/** The name used before mailboxes other than Gmail. */
export type GmailAccountRow = MailAccount;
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
    /** The References and In-Reply-To Message-IDs, for replies on the same thread. */
    refs?: string;
    /** Why it is not a conversation ("Mailing list", "Promotions", ...), null for real mail. */
    bulk: string | null;
    /** Its files (none: []). Undefined for mail stored before files were kept, until scanned (mail/sync.ts). */
    attachments?: MailAttachment[];
}
/** The tables need DATA_DIR; without it (unit tests of other parts) there is no mail at all. */
export declare const gmailDbAvailable: () => boolean;
/** The database with the mail tables created (db/labels-db.ts uses it too). */
export declare function gmailDb(): import("node:sqlite").DatabaseSync;
export declare function listAccounts(): MailAccount[];
export declare function getAccount(email: string): MailAccount | null;
/** Connecting an account again keeps its folders and imported mail, with the new settings and password. */
export declare function upsertAccount(a: Pick<MailAccount, "email" | "name" | "provider" | "auth" | "username" | "secret" | "imap" | "smtp"> & {
    scopes?: string;
    connectedAt?: number;
}): void;
export declare function removeAccount(email: string): void;
type SyncPatch = Partial<Pick<MailAccount, "importDone" | "imported" | "total" | "lastSyncAt" | "error" | "expired" | "secret">>;
export declare function updateSync(email: string, patch: SyncPatch): void;
export interface FolderRow {
    account: string;
    path: string;
    special?: string;
    uidValidity?: string;
    /** The next UID to read: everything below it has been read once. */
    uidNext?: number;
    modseq?: string;
    /** Deep import: every UID from here up is imported; null before it starts. */
    importLow?: number;
    importDone: boolean;
    messages?: number;
}
export declare function folders(account: string): FolderRow[];
export declare function saveFolder(f: FolderRow): void;
/** A folder that is gone, or whose UIDs no longer mean the same (UIDVALIDITY changed): forget where its messages were. */
export declare function forgetFolder(account: string, path: string, dropRow?: boolean): void;
export declare function saveLocations(account: string, path: string, rows: {
    uid: number;
    id: string;
}[]): void;
/** UIDs of this folder already read. */
export declare function knownUids(account: string, path: string, uids: number[]): Set<number>;
export declare function locationsIn(account: string, path: string): {
    uid: number;
    id: string;
}[];
export declare function locationsOf(account: string, id: string): {
    path: string;
    uid: number;
}[];
/** Messages removed from a folder; a message left in no folder is deleted. Returns the ids deleted. */
export declare function removeLocations(account: string, path: string, uids: number[]): string[];
/** The thread of a stored message with one of these Message-IDs (a reply joins the thread it answers). */
export declare function threadOfMessageIds(account: string, messageIds: string[]): string | undefined;
export declare function labelsOf(account: string, id: string): string[] | undefined;
export declare function saveMessages(rows: StoredMessage[]): number;
/** Which of these ids are already stored (the import skips them). */
export declare function knownIds(account: string, ids: string[]): Set<string>;
/** Tests: start every account's sync and import from scratch (accounts and passwords stay). */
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
    refs: string | null;
    bulk: string | null;
    attachments?: string | null;
};
export declare const toStoredRow: (r: MessageSql) => StoredMessage;
/** Mail stored before files were kept, newest first, with where it is: for the scan that fills them in. */
export declare function unscannedMail(account: string, limit: number): {
    id: string;
    path: string;
    uid: number;
}[];
/** Mail stored before files were kept that is nowhere any more: nothing to scan. */
export declare function markScanned(account: string, ids: string[]): void;
export declare function setAttachments(account: string, id: string, files: MailAttachment[]): void;
/** The files of these messages (by id, any account), for those that have some. */
export declare function filesOf(ids: string[]): Map<string, {
    account: string;
    id: string;
    files: MailAttachment[];
}>;
/** One stored file of a message (GET /api/media only reads files the inbox knows of). */
export declare function attachmentOf(account: string, id: string, part: string): MailAttachment | undefined;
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
    media?: Attachment[];
    /** text only names the media (no text). */
    mediaText?: boolean;
}
/** One sender's bulk mail in one account, newest first. */
export declare function senderMail(account: string, from: string, before?: number, limit?: number): MailItem[];
/**
 * The conversation with these addresses in one account before `before`, newest first: mail from them,
 * or to or CC them (exact addresses), without bulk mail and drafts.
 */
export declare function earlierMail(account: string, addresses: string[], own: string[], before: number, limit?: number): MailItem[];
/** For tests: every stored message of one account. */
export declare function messagesInAccountForTests(account: string): StoredMessage[];
export {};

import { type StoredMessage } from "@/db/gmail-db";
import type { GmailThread, MessagePayload, RawSignal, Store } from "@/engine/types";
export declare const GMAIL_SCOPES: string[];
/** Optional: put labels on mail in Gmail (Imprint's and the owner's corrections). Without it, labels stay in the app. */
export declare const GMAIL_LABEL_SCOPE = "https://www.googleapis.com/auth/gmail.modify";
/** This account let Imprint put labels on its mail. */
export declare const canLabel: (scopes?: string) => boolean;
export declare function gmailConfigured(): boolean;
/** The owner's connected Gmail addresses, oldest first (the first one is the default for new mail). */
export declare function gmailAccounts(): string[];
export declare function gmailConnected(): boolean;
export interface GmailAccountStatus {
    email: string;
    expired: boolean;
    error?: string;
    lastSyncAt?: number;
    import: {
        done: boolean;
        imported: number;
        total?: number;
    };
    /** Labels go to Gmail too (the account granted gmail.modify). */
    canLabel: boolean;
}
/** For /api/state. The top-level fields summarize every account (the screens read them as before). */
export declare function gmailStatus(): {
    configured: boolean;
    connected: boolean;
    email: string;
    lastSyncAt: number | undefined;
    error: string | undefined;
    expired: boolean;
    accounts: GmailAccountStatus[];
};
/** Disconnect one account: Google forgets the grant, its mail and sync position are deleted here. */
export declare function disconnectGmail(store: Store, email: string): Promise<void>;
export declare function gmailAuthUrl(redirectUri: string, loginHint?: string): string;
/** Adds (or reconnects) the account Google signed in; returns its address. */
export declare function finishGmailAuth(store: Store, code: string, state: string): Promise<string>;
export declare class GmailError extends Error {
    readonly status: number;
    /** Google's reason, e.g. "rateLimitExceeded" (403/429 mean: slow down). */
    readonly reason?: string | undefined;
    constructor(status: number, message: string, 
    /** Google's reason, e.g. "rateLimitExceeded" (403/429 mean: slow down). */
    reason?: string | undefined);
    get rateLimited(): boolean;
}
/** One call to one account's mailbox. Every call passes the guard (reads and drafts only). */
export declare function gmailApi<T>(store: Store, account: string, method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<T>;
interface GmailHeader {
    name: string;
    value: string;
}
interface GmailPart {
    mimeType?: string;
    headers?: GmailHeader[];
    body?: {
        data?: string;
    };
    parts?: GmailPart[];
}
export interface GmailMessage {
    id: string;
    threadId: string;
    labelIds?: string[];
    internalDate?: string;
    snippet?: string;
    payload?: GmailPart;
}
export interface GmailThreadData {
    id: string;
    messages?: GmailMessage[];
}
export declare function header(m: GmailMessage, name: string): string | undefined;
export declare function parseAddress(value: string | undefined): {
    name?: string;
    email: string;
} | null;
export declare const NO_REPLY: RegExp;
export declare function bulkReason(m: GmailMessage): string | null;
export declare function stripQuoted(text: string): string;
export declare function bodyOf(m: GmailMessage): string;
export type ThreadRead = {
    signals: RawSignal[];
    ref: GmailThread;
    counterpart: string;
} | {
    skip: string;
};
/** `me`: the account the thread is in, or all of the owner's addresses (mail between them is "only you"). */
export declare function signalsFromThread(t: GmailThreadData, me: string | string[]): ThreadRead;
export declare function listThreads(store: Store, account: string, days: number, max: number): Promise<string[]>;
export declare function getThread(store: Store, account: string, id: string): Promise<GmailThreadData>;
/** A Gmail message as kept in gmail_messages: addresses, labels, why it is bulk, and stripped text. */
export declare function toStored(account: string, m: GmailMessage): StoredMessage;
export declare const threadKey: (account: string, counterpart: string) => string;
/**
 * The thread a reply to this address goes on: in `account` when the person has one (Gmail people are
 * one per account), else the most recent one across the owner's accounts.
 */
export declare function gmailThreadFor(store: Store, address: string, account?: string): (GmailThread & {
    key: string;
}) | undefined;
export declare function replySubject(subject: string | undefined): string;
export declare function draftMime(p: MessagePayload, from: string, ref?: GmailThread): string;
/**
 * Saved in the person's own account (`account`), or else the one their latest thread is in, from that
 * address; mail to someone new goes in the first account.
 */
export declare function saveGmailDraft(store: Store, p: MessagePayload, personAccount?: string): Promise<{
    draftId: string;
    account: string;
}>;
export declare function simulateEmail(store: Store, p: MessagePayload): void;
export {};

import { type MailAccount } from "@/db/gmail-db";
import type { GmailThread, MessagePayload, Store } from "@/engine/types";
import { type MailSettings } from "./autoconfig";
import { type Credentials } from "./imap";
/** The owner's connected addresses, oldest first (the first one is the default for new mail). */
export declare function gmailAccounts(): string[];
export declare function gmailConnected(): boolean;
export declare function credentialsFor(a: MailAccount): Promise<Credentials>;
export interface MailAccountStatus {
    email: string;
    name: string;
    provider: "gmail" | "imap";
    server: string;
    auth: "password" | "google";
    expired: boolean;
    error?: string;
    lastSyncAt?: number;
    import: {
        done: boolean;
        imported: number;
        total?: number;
    };
    /** Labels go to the mailbox too (Gmail). */
    canLabel: boolean;
}
/** For /api/state. The top-level fields summarize every account (the screens read them as before). */
export declare function gmailStatus(): {
    /** Mail can always be connected (IMAP); kept for the screens that asked whether Google was set up. */
    configured: boolean;
    /** "Sign in with Google" is offered (the self-hoster set up their own Google client). */
    googleSignIn: boolean;
    connected: boolean;
    email: string;
    lastSyncAt: number | undefined;
    error: string | undefined;
    expired: boolean;
    accounts: MailAccountStatus[];
};
export interface ConnectInput {
    email: string;
    password: string;
    name?: string;
    /** Typed in by the owner; otherwise found from the address. */
    settings?: Pick<MailSettings, "imap" | "smtp" | "username">;
}
/** What the app shows before connecting: the settings that will be tried first, and where they came from. */
export declare function discover(email: string): Promise<MailSettings>;
/**
 * Try the settings (found or typed) with a real login over IMAP and SMTP; save the first that works.
 * The password is never saved when the login fails.
 */
export declare function connectAccount(store: Store, input: ConnectInput, tries?: MailSettings[]): Promise<{
    email: string;
    settings: MailSettings;
}>;
/** Disconnect one mailbox: its mail, folders, labels and password are deleted here. */
export declare function disconnectAccount(store: Store, email: string): Promise<void>;
/** A login that failed for a reason other than the password: shown on the account, retried later. */
export declare function markError(email: string, error: string): void;
export declare const threadKey: (account: string, counterpart: string) => string;
/**
 * The thread a reply to this address goes on: in `account` when the person has one (people are one
 * per account), else the most recent one across the owner's accounts.
 */
export declare function gmailThreadFor(store: Store, address: string, account?: string): (GmailThread & {
    key: string;
}) | undefined;
export declare function replySubject(subject: string | undefined): string;
export declare function simulateEmail(store: Store, p: MessagePayload): void;

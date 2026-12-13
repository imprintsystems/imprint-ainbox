import { keyIdOf } from "@ainbox/remote";
export interface RemoteState {
    relayUrl: string;
    /** The website the phone opens, as the relay names it in its links (its PUBLIC_URL). */
    website?: string;
    token?: string;
    email?: string;
    link?: {
        code: string;
        pollSecret: string;
        url: string;
        at: number;
    };
    /** The inbox key, and the owner's 6-digit code for pairing phones. */
    key?: string;
    code?: string;
    /** The last pairing attempt (one every PAIR_EVERY_MS, from anyone). */
    lastPairAt?: number;
    /** Wrong codes typed on a phone, newest first; `seen`: the owner dismissed the warning. */
    alerts?: {
        at: number;
        label: string;
        seen?: boolean;
    }[];
    phones: {
        label: string;
        at: number;
    }[];
    error?: string;
    /** The account made at first launch: its email, and the token that links this computer later. */
    account?: {
        email: string;
        token: string;
    };
    signup?: {
        code: string;
        pollSecret: string;
        url: string;
        at: number;
    };
    /** First launch: the account screen was skipped; the email screen was answered (or passed). */
    accountSkipped?: boolean;
    emailDone?: boolean;
    /** An email given for our news that couldn't reach the service yet: sent again later. */
    pendingEmail?: string;
}
export declare const PAIR_EVERY_MS = 30000;
export type Inject = (method: string, path: string, headers: Record<string, string>, body?: string) => Promise<{
    status: number;
    headers: Record<string, string>;
    body: Buffer;
}>;
/** Phone access exists only in the desktop app's own inbox (no login there; the phone gets in with the inbox key). */
export declare const remoteAvailable: () => boolean;
/** Which first-launch screen to show: the account, the email for our news, or none. */
export declare function accountStep(): "account" | "email" | null;
export declare function remoteView(): {
    account: {
        email: string;
    } | null;
    signingUp: {
        url: string;
    } | null;
    accountStep: "email" | "account" | null;
    available: boolean;
    relayUrl: string;
    linked: boolean;
    email: string | null;
    linking: {
        url: string;
    } | null;
    hasCode: boolean;
    alerts: {
        at: number;
        label: string;
        seen?: boolean;
    }[];
    connected: boolean;
    phones: {
        label: string;
        at: number;
    }[];
    error: string | null;
    website: string;
};
export declare function startLink(): Promise<{
    url: string;
}>;
export declare function startSignup(): Promise<{
    url: string;
}>;
/** "I don't want to connect nor receive emails": the email screen comes next. */
export declare function skipAccount(): void;
/** The email screen: an email for our news, or none (empty). Kept here and sent later if the service can't be reached. */
export declare function giveEmail(email: string): Promise<void>;
/** Set (or change) the code. The key stays the same: phones already paired keep working. */
export declare function setCode(code: string): Promise<void>;
/** A new inbox key: every phone (a lost one too) has to pair again with the code. */
export declare function newKey(): Promise<void>;
/** The owner saw the wrong-code warnings. */
export declare function seenAlerts(): void;
/** Turn phone access off: the account forgets this computer, and we forget the account and key. */
export declare function turnOff(): Promise<void>;
/** Connect when linked and the key is set; reconnect after drops, waiting longer each time. */
export declare function connect(): void;
/** One message from the relay (exported for tests). */
export declare function onRelay(ws: WebSocket, raw: string): Promise<void>;
/** At start (server.ts): how to answer the phone's calls, and connect if phone access is on. */
export declare function startRemote(inject: Inject): void;
/** For tests: a first launch with nothing answered, or with an account. */
export declare function forgetAccountForTests(): void;
export declare function setAccountForTests(account: {
    email: string;
    token: string;
}): void;
/** For tests. */
export declare function resetRemote(): void;
export { keyIdOf };

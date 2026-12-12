import { keyIdOf } from "@ainbox/remote";
export interface RemoteState {
    relayUrl: string;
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
}
export declare const PAIR_EVERY_MS = 30000;
export type Inject = (method: string, path: string, headers: Record<string, string>, body?: string) => Promise<{
    status: number;
    headers: Record<string, string>;
    body: Buffer;
}>;
/** Phone access exists only in the desktop app's own inbox (no login there; the phone gets in with the inbox key). */
export declare const remoteAvailable: () => boolean;
export declare function remoteView(): {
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
/** At start (server.ts): how to answer the phone's calls, and connect if phone access is on. */
export declare function startRemote(inject: Inject): void;
/** For tests. */
export declare function resetRemote(): void;
export { keyIdOf };

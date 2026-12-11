import { type Artifact, type ArtifactKind, type Loop, type NeverRule, type Person, type RawSignal, type ShadowPattern, type Store } from "@/engine/types";
export declare class FirewallError extends Error {
    constructor();
}
export declare class Gate2Error extends Error {
    constructor(kind: ArtifactKind);
}
export declare const OUTWARD_KINDS: ArtifactKind[];
export declare const GRADUATABLE_KINDS: ArtifactKind[];
export declare function isDryRun(): boolean;
/**
 * Every call to a Gmail mailbox. Reading and saving drafts are free. Sending is drafts.send of a draft
 * the owner pressed Send on, once its undo window is over (engine/sending.ts marks it "sending"), with
 * DRY_RUN off. Nothing else can send: no messages.send, no MCP path, no send without a press.
 */
export declare function assertGmailRequest(store: Store, method: string, path: string, body?: unknown): void;
export declare function assertSlackRequest(store: Store, method: string): void;
/**
 * Every call the backend makes to the inbox's Matrix server. Reading, accepting the bridges'
 * invites and saving the sync filter are free; a message into a bridged room is the only
 * outward write, and only once DRY_RUN is off (the caller has the user's Send press).
 */
export declare function assertMatrixRequest(store: Store, method: string, path: string): void;
/** The bridges' API: connect/disconnect accounts, search people, open a chat. Never messages. */
export declare function assertBridgeRequest(store: Store, method: string, path: string): void;
export declare function assertGmailDraft(store: Store, artifact: Artifact, auth: Authorization | null): void;
export declare function assertWorkScope(store: Store, person: Person, what: string): void;
export type Authorization = {
    kind: "user_approval";
    userId: string;
} | {
    kind: "zero_touch";
    pattern: ShadowPattern;
};
export declare function assertGate2(store: Store, artifact: Artifact, auth: Authorization | null): void;
export declare function matchNever(store: Store, signal: RawSignal): NeverRule | null;
export declare function activeLoopFor(store: Store, personId: string): Loop | undefined;
export declare function assertSingleActiveLoop(store: Store, personId: string): void;
export declare function executeOnce<T>(store: Store, artifact: Artifact, run: () => Promise<T> | T): Promise<T | null>;

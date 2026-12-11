import type { Artifact, GmailSend, Loop, MessagePayload, Person, Store } from "./types";
export declare const SEND_DELAY_MS = 5000;
export declare function pendingSendFor(store: Store, personId: string): GmailSend | undefined;
/**
 * Called right after Send saved the draft. DRY_RUN on: nothing is held, the draft just stays (null).
 * A second press while one is pending for this person returns the pending one.
 */
export declare function scheduleSend(store: Store, x: {
    person: Person;
    loop?: Loop;
    artifact: Artifact;
    account: string;
    draftId: string;
    payload: MessagePayload;
}): GmailSend | null;
/** Undo: only before sendAt. The card comes back with the text as it was sent. */
export declare function undoSend(store: Store, sendId: string): GmailSend;
/** On start: a send whose timer died with the process did not go out. */
export declare function failInterruptedSends(store: Store): void;
/** For /api/state: what the page needs to show the countdown, Undo and errors. */
export declare function sendsView(store: Store): {
    body: string | undefined;
    personName: string;
    id: string;
    personId: string;
    loopId?: string;
    artifactId: string;
    account: string;
    to: string;
    subject?: string;
    pressedAt: number;
    sendAt: number;
    state: "pending" | "sending" | "sent" | "cancelled" | "failed";
    error?: string;
    sentAt?: number;
}[];
/** For tests. */
export declare function clearSendTimers(): void;

import type { GmailThread, MessagePayload, Store } from "@/engine/types";
export declare class MailError extends Error {
    constructor(message: string);
}
/** The message as it is saved and sent: plain text, threaded on the conversation it answers. */
export declare function composeMime(p: MessagePayload, from: {
    name: string;
    email: string;
}, ref: GmailThread | undefined, messageId: string): Promise<Buffer>;
/**
 * Saved in the person's own account (`personAccount`), or else the one their latest thread is in, from
 * that address; mail to someone new goes in the first account.
 */
export declare function saveGmailDraft(store: Store, p: MessagePayload, personAccount?: string): Promise<{
    draftId: string;
    account: string;
}>;
/**
 * Send Imprint's draft `draftId` from `account`: only once the owner's Send is due (the guard checks).
 * Read back as saved, sent over SMTP, copied to Sent (not on Gmail: it keeps its own), draft deleted.
 */
export declare function sendDraft(store: Store, account: string, draftId: string, to: string): Promise<void>;

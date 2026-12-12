import type { StoredMessage } from "@/db/gmail-db";
import type { Attachment, GmailThread, RawSignal } from "@/engine/types";
export interface Address {
    name?: string;
    email: string;
}
export declare function parseAddress(value: string | undefined): Address | null;
/** imapflow's envelope addresses. */
export declare const fromEnvelope: (list: {
    name?: string;
    address?: string;
}[] | undefined) => Address[];
/** A raw header block (what FETCH BODY[HEADER.FIELDS (...)] returns) as lowercase name -> value. */
export declare function parseHeaders(raw: Buffer | string | undefined): Record<string, string>;
/** Message-IDs in a References or In-Reply-To value, in order. */
export declare const messageIds: (v: string | undefined) => string[];
export interface BodyNode {
    part?: string;
    type: string;
    parameters?: Record<string, string>;
    encoding?: string;
    size?: number;
    disposition?: string;
    dispositionParameters?: Record<string, string>;
    childNodes?: BodyNode[];
}
/** A file in a message, as stored: its MIME part number, read from the mailbox when opened. */
export interface MailAttachment {
    part: string;
    name?: string;
    mime: string;
    /** Bytes, about (from the encoded size). */
    size?: number;
}
/**
 * The files of a message: parts marked as attachments, files of other types, and pictures in the body
 * unless small (logos, signatures). The text and HTML of the body are not files; a forwarded message
 * counts as one file.
 */
export declare function attachmentsOf(root: BodyNode | undefined): MailAttachment[];
export interface TextPart {
    part: string;
    html: boolean;
    encoding: string;
    charset: string;
    size: number;
}
/** The part to read: the first text/plain that isn't an attachment, else the first such text/html. */
export declare function pickTextPart(root: BodyNode | undefined): TextPart | null;
/** The raw bytes of a part, as the server sends them, to text. */
export declare function decodePart(raw: Buffer, encoding: string, charset: string): string;
export declare function stripQuoted(text: string): string;
/** What the inbox keeps of a body: the new text of the message, without quoted replies. */
export declare function bodyText(decoded: string, html: boolean): string;
/** Gmail's labels and flags -> label ids. The owner's own labels become Label_<name>. */
export declare function gmailLabels(labels: Iterable<string> | undefined, flags: Iterable<string> | undefined, categories?: string[]): string[];
/** Other providers: the folder's special use, and flags. No learned labels there (yet). */
export declare function folderLabels(specialUse: string | undefined, flags: Iterable<string> | undefined): string[];
/** Gmail's tabs, found with X-GM-RAW searches (they aren't labels over IMAP). */
export declare const GMAIL_CATEGORIES: Record<string, string>;
export declare const NO_REPLY: RegExp;
/** Why a message isn't a conversation, or null. */
export declare function bulkReason(labels: string[], headers: Record<string, string>, from: string): string | null;
/**
 * One id per message for the whole account: Gmail's own (X-GM-MSGID); else from its Message-ID, so
 * the same message in two folders is kept once; else from where it is (folder, UIDVALIDITY, UID).
 */
export declare function messageKey(x: {
    gmailId?: string;
    messageId?: string;
    folder: string;
    uidValidity: bigint | number | string;
    uid: number;
}): string;
/**
 * The thread of a message: Gmail's own (X-GM-THRID); else the thread of any message it answers that is
 * already stored (`known`), else one named after the first message of the conversation it names.
 */
export declare function threadKeyFor(x: {
    gmailThreadId?: string;
    messageId?: string;
    refs: string[];
    known: (ids: string[]) => string | undefined;
}): string;
export type ThreadRead = {
    signals: RawSignal[];
    ref: GmailThread;
    counterpart: string;
} | {
    skip: string;
};
/** A thread's stored messages -> signals for the person on the other side. `me`: the owner's addresses. */
export declare function signalsFromThread(threadId: string, messages: StoredMessage[], me: string | string[]): ThreadRead;
/** A message's stored files as the page shows them; their bytes come from GET /api/media?src=mail:... */
export declare function mailMedia(account: string, id: string, files: MailAttachment[] | undefined): Attachment[];
export declare const mailSrc: (account: string, id: string, part: string) => string;
export declare function parseMailSrc(src: string): {
    account: string;
    id: string;
    part: string;
} | null;

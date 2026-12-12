// Turning what an IMAP server returns into what the inbox keeps: pure functions, no network.
//   - which part of a message holds its text, and how to decode it
//   - Gmail's labels and categories in the label names the rest of the code uses (INBOX, SENT, DRAFT,
//     CATEGORY_PROMOTIONS, Label_<name>...), folders for other providers
//   - why a message is bulk, which thread it belongs to, and a thread's messages as engine signals
import { createHash } from "node:crypto";
import type { StoredMessage } from "@/db/gmail-db";
import { kindOfMime, mediaLabel } from "@/engine/media";
import { plainText } from "@/engine/text";
import type { Attachment, GmailThread, RawSignal } from "@/engine/types";

// ---- addresses

export interface Address {
  name?: string;
  email: string;
}

export function parseAddress(value: string | undefined): Address | null {
  if (!value) return null;
  const angle = value.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>/);
  if (angle) return { name: angle[1].trim() || undefined, email: angle[2].trim().toLowerCase() };
  const bare = value.match(/[^\s<>,"]+@[^\s<>,"]+/);
  return bare ? { email: bare[0].toLowerCase() } : null;
}

/** imapflow's envelope addresses. */
export const fromEnvelope = (list: { name?: string; address?: string }[] | undefined): Address[] =>
  (list ?? []).filter((a) => a.address).map((a) => ({ name: a.name?.trim() || undefined, email: a.address!.trim().toLowerCase() }));

// ---- headers

/** A raw header block (what FETCH BODY[HEADER.FIELDS (...)] returns) as lowercase name -> value. */
export function parseHeaders(raw: Buffer | string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  const text = raw.toString().replace(/\r\n/g, "\n").replace(/\n[ \t]+/g, " ");
  for (const line of text.split("\n")) {
    const i = line.indexOf(":");
    if (i < 1) continue;
    const name = line.slice(0, i).trim().toLowerCase();
    out[name] = out[name] ? `${out[name]} ${line.slice(i + 1).trim()}` : line.slice(i + 1).trim();
  }
  return out;
}

/** Message-IDs in a References or In-Reply-To value, in order. */
export const messageIds = (v: string | undefined): string[] => v?.match(/<[^<>\s]+>/g) ?? [];

// ---- body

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

/** Pictures in a message's body smaller than this (logos, signatures, tracking pixels) aren't listed. */
const SMALL_INLINE_IMAGE = 20_000;

/**
 * The files of a message: parts marked as attachments, files of other types, and pictures in the body
 * unless small (logos, signatures). The text and HTML of the body are not files; a forwarded message
 * counts as one file.
 */
export function attachmentsOf(root: BodyNode | undefined): MailAttachment[] {
  const out: MailAttachment[] = [];
  const walk = (n: BodyNode) => {
    const type = n.type.toLowerCase();
    const name = n.dispositionParameters?.filename || n.parameters?.name || undefined;
    const attached = n.disposition?.toLowerCase() === "attachment";
    if (type.startsWith("multipart/")) {
      for (const c of n.childNodes ?? []) walk(c);
      return;
    }
    const size = n.size === undefined ? undefined : (n.encoding ?? "").toLowerCase() === "base64" ? Math.round((n.size * 3) / 4) : n.size;
    const add = () => out.push({ part: n.part || "1", ...(name ? { name } : {}), mime: type, ...(size !== undefined ? { size } : {}) });
    if (type === "message/rfc822") return attached || name ? add() : undefined;
    if (attached) return add();
    if (type.startsWith("text/")) return name ? add() : undefined;
    if (type.startsWith("image/")) return (n.size ?? 0) >= SMALL_INLINE_IMAGE ? add() : undefined;
    add();
  };
  if (root) walk(root);
  return out;
}

export interface TextPart {
  part: string;
  html: boolean;
  encoding: string;
  charset: string;
  size: number;
}

/** The part to read: the first text/plain that isn't an attachment, else the first such text/html. */
export function pickTextPart(root: BodyNode | undefined): TextPart | null {
  const found: { plain?: BodyNode; html?: BodyNode } = {};
  const walk = (n: BodyNode) => {
    if (n.disposition?.toLowerCase() === "attachment") return;
    const t = n.type.toLowerCase();
    if (t === "text/plain" && !found.plain) found.plain = n;
    else if (t === "text/html" && !found.html) found.html = n;
    for (const c of n.childNodes ?? []) walk(c);
  };
  if (root) walk(root);
  const n = found.plain ?? found.html;
  if (!n) return null;
  // A single-part message has no part number: its body is part 1.
  return { part: n.part || "1", html: n === found.html, encoding: (n.encoding ?? "7bit").toLowerCase(), charset: n.parameters?.charset ?? "utf-8", size: n.size ?? 0 };
}

function decodeQuotedPrintable(s: string): Buffer {
  const soft = s.replace(/=\r?\n/g, "");
  const bytes: number[] = [];
  for (let i = 0; i < soft.length; i++) {
    const c = soft[i];
    if (c === "=" && /^[0-9A-Fa-f]{2}$/.test(soft.slice(i + 1, i + 3))) {
      bytes.push(parseInt(soft.slice(i + 1, i + 3), 16));
      i += 2;
    } else bytes.push(...Buffer.from(c, "latin1"));
  }
  return Buffer.from(bytes);
}

/** The raw bytes of a part, as the server sends them, to text. */
export function decodePart(raw: Buffer, encoding: string, charset: string): string {
  const bytes = encoding === "base64" ? Buffer.from(raw.toString("latin1").replace(/[^A-Za-z0-9+/=]/g, ""), "base64") : encoding === "quoted-printable" ? decodeQuotedPrintable(raw.toString("latin1")) : raw;
  try {
    return new TextDecoder(charset.toLowerCase() === "us-ascii" ? "utf-8" : charset).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (/^>/.test(l)) continue;
    if (/^(-{2,}\s*(Original Message|Ursprüngliche Nachricht)|_{5,}|From: .+|Von: .+)/i.test(l)) break;
    if (/^(On|Am|Le) .+/.test(l) && (/(wrote|schrieb|écrit)\s?:$/.test(l) || /(wrote|schrieb|écrit)\s?:$/.test(lines[i + 1]?.trim() ?? ""))) break;
    out.push(lines[i]);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, 4000);
}

/** What the inbox keeps of a body: the new text of the message, without quoted replies. */
export function bodyText(decoded: string, html: boolean): string {
  const text = html ? plainText(decoded.replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/gi, "")) : decoded;
  return stripQuoted(text);
}

// ---- labels

/** Gmail's IMAP names for its system labels -> the names used across the code. */
const GMAIL_SYSTEM: Record<string, string> = {
  "\\Inbox": "INBOX",
  "\\Sent": "SENT",
  "\\Draft": "DRAFT",
  "\\Important": "IMPORTANT",
  "\\Starred": "STARRED",
  "\\Spam": "SPAM",
  "\\Trash": "TRASH",
};

/** Gmail's labels and flags -> label ids. The owner's own labels become Label_<name>. */
export function gmailLabels(labels: Iterable<string> | undefined, flags: Iterable<string> | undefined, categories: string[] = []): string[] {
  const out = new Set<string>();
  for (const l of labels ?? []) {
    if (GMAIL_SYSTEM[l]) out.add(GMAIL_SYSTEM[l]);
    else if (!l.startsWith("\\")) out.add(`Label_${l}`);
  }
  const f = new Set(flags ?? []);
  if (!f.has("\\Seen")) out.add("UNREAD");
  if (f.has("\\Flagged")) out.add("STARRED");
  if (f.has("\\Draft")) out.add("DRAFT");
  for (const c of categories) out.add(c);
  return [...out];
}

/** Other providers: the folder's special use, and flags. No learned labels there (yet). */
export function folderLabels(specialUse: string | undefined, flags: Iterable<string> | undefined): string[] {
  const out = new Set<string>();
  const use = { "\\Inbox": "INBOX", "\\Sent": "SENT", "\\Drafts": "DRAFT", "\\Junk": "SPAM", "\\Trash": "TRASH" }[specialUse ?? ""];
  if (use) out.add(use);
  const f = new Set(flags ?? []);
  if (!f.has("\\Seen")) out.add("UNREAD");
  if (f.has("\\Flagged")) out.add("STARRED");
  if (f.has("\\Draft")) out.add("DRAFT");
  return [...out];
}

/** Gmail's tabs, found with X-GM-RAW searches (they aren't labels over IMAP). */
export const GMAIL_CATEGORIES: Record<string, string> = {
  CATEGORY_PROMOTIONS: "category:promotions",
  CATEGORY_SOCIAL: "category:social",
  CATEGORY_UPDATES: "category:updates",
  CATEGORY_FORUMS: "category:forums",
};

// ---- bulk

const BULK_LABELS: Record<string, string> = {
  CATEGORY_PROMOTIONS: "Promotions",
  CATEGORY_SOCIAL: "Social updates",
  CATEGORY_UPDATES: "Updates",
  CATEGORY_FORUMS: "Forum mail",
  SPAM: "Spam",
  TRASH: "Deleted",
};
export const NO_REPLY = /^(no-?reply|do-?not-?reply|notifications?|notify|alerts?|mailer-daemon|postmaster|bounces?|news|newsletters?|digest|updates|marketing|billing|receipts?|invoices?)([+._-][^@]*)?@/i;

/** Why a message isn't a conversation, or null. */
export function bulkReason(labels: string[], headers: Record<string, string>, from: string): string | null {
  const label = labels.find((l) => BULK_LABELS[l]);
  if (label) return BULK_LABELS[label];
  if (headers["list-unsubscribe"] || headers["list-id"]) return "Mailing list";
  if (/bulk|list|junk/i.test(headers.precedence ?? "")) return "Bulk mail";
  const auto = headers["auto-submitted"]?.trim().toLowerCase();
  if (auto && auto !== "no") return "Sent automatically";
  if (from && NO_REPLY.test(from)) return "No-reply sender";
  return null;
}

// ---- ids and threads

const short = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 20);

/**
 * One id per message for the whole account: Gmail's own (X-GM-MSGID); else from its Message-ID, so
 * the same message in two folders is kept once; else from where it is (folder, UIDVALIDITY, UID).
 */
export function messageKey(x: { gmailId?: string; messageId?: string; folder: string; uidValidity: bigint | number | string; uid: number }): string {
  if (x.gmailId) return x.gmailId;
  if (x.messageId) return `m-${short(x.messageId.toLowerCase())}`;
  return `u-${short(`${x.folder}\n${x.uidValidity}\n${x.uid}`)}`;
}

/**
 * The thread of a message: Gmail's own (X-GM-THRID); else the thread of any message it answers that is
 * already stored (`known`), else one named after the first message of the conversation it names.
 */
export function threadKeyFor(x: { gmailThreadId?: string; messageId?: string; refs: string[]; known: (ids: string[]) => string | undefined }): string {
  if (x.gmailThreadId) return x.gmailThreadId;
  const known = x.refs.length ? x.known(x.refs) : undefined;
  if (known) return known;
  const root = x.refs[0] ?? x.messageId;
  return root ? `t-${short(root.toLowerCase())}` : `t-${short(String(Math.random()))}`;
}

// ---- a thread as engine signals

export type ThreadRead = { signals: RawSignal[]; ref: GmailThread; counterpart: string } | { skip: string };

/** A thread's stored messages -> signals for the person on the other side. `me`: the owner's addresses. */
export function signalsFromThread(threadId: string, messages: StoredMessage[], me: string | string[]): ThreadRead {
  const own = new Set((Array.isArray(me) ? me : [me]).map((e) => e.toLowerCase()));
  const msgs = messages.filter((m) => !m.labels.includes("DRAFT")).sort((a, b) => a.at - b.at);
  if (!msgs.length) return { skip: "Empty" };
  const mine = (m: StoredMessage) => m.labels.includes("SENT") || own.has(m.from);
  const inbound = msgs.filter((m) => !mine(m));
  for (const m of inbound) if (m.bulk) return { skip: m.bulk };
  const lastIn = inbound[inbound.length - 1];
  const last = msgs[msgs.length - 1];
  const other: Address | undefined = lastIn ? { name: lastIn.fromName, email: lastIn.from } : last.to.map((email) => ({ email })).find((a) => !own.has(a.email));
  if (!other || own.has(other.email)) return { skip: "Only you" };
  if (NO_REPLY.test(other.email)) return { skip: "No-reply sender" };
  const signals = msgs
    .map<RawSignal>((m) => {
      const media = mailMedia(m.account, m.id, m.attachments);
      const text = m.text || m.snippet;
      return {
        channel: "gmail",
        direction: mine(m) ? "outbound" : "inbound",
        externalId: `gmail-${m.id}`,
        occurredAt: m.at,
        subject: m.subject,
        text: text.trim() ? text : mediaLabel(media),
        ...(media.length ? { media } : {}),
        ...(media.length && !text.trim() ? { mediaText: true } : {}),
        from: { name: other.name, email: other.email },
      };
    })
    .filter((s) => s.text.trim());
  const references = [last.refs, last.messageId].filter(Boolean).join(" ") || undefined;
  return { signals, counterpart: other.email, ref: { threadId, messageId: last.messageId, references, subject: msgs[0].subject, lastAt: last.at } };
}

/** A message's stored files as the page shows them; their bytes come from GET /api/media?src=mail:... */
export function mailMedia(account: string, id: string, files: MailAttachment[] | undefined): Attachment[] {
  return (files ?? []).map((f) => ({
    kind: f.mime === "message/rfc822" ? "file" : kindOfMime(f.mime),
    name: f.name ?? (f.mime === "message/rfc822" ? "Forwarded message.eml" : undefined),
    mime: f.mime,
    ...(f.size !== undefined ? { size: f.size } : {}),
    src: mailSrc(account, id, f.part),
  }));
}

export const mailSrc = (account: string, id: string, part: string) => `mail:${encodeURIComponent(account)}/${encodeURIComponent(id)}/${part}`;

export function parseMailSrc(src: string): { account: string; id: string; part: string } | null {
  const m = src.match(/^mail:([^/]+)\/([^/]+)\/(\d+(?:\.\d+)*)$/);
  if (!m) return null;
  try {
    return { account: decodeURIComponent(m[1]), id: decodeURIComponent(m[2]), part: m[3] };
  } catch {
    return null;
  }
}

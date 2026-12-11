import type { ServerRow } from "@/db/gmail-db";
import { type Credentials } from "./imap";
export declare function smtpTransport(server: ServerRow, cred: Credentials): import("nodemailer").Mail<import("nodemailer").SMTPSentMessageInfo, import("nodemailer").SMTPTransportOptions>;
export declare function explainSmtpError(e: unknown, host: string, gmail: boolean): Error;
export declare function verifySmtp(server: ServerRow, cred: Credentials, gmail: boolean): Promise<void>;

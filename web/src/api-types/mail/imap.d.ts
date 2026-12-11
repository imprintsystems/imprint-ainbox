import { ImapFlow } from "imapflow";
import type { MailAccount, ServerRow } from "@/db/gmail-db";
/** The server refused the login: the owner has to enter the password again (or sign in again). */
export declare class LoginRefused extends Error {
    constructor(message: string);
}
export interface Credentials {
    username: string;
    password?: string;
    accessToken?: string;
}
export declare function imapClient(server: ServerRow, cred: Credentials, id?: string): ImapFlow;
/** Turn imapflow's errors into one the owner can act on. */
export declare function explainImapError(e: unknown, host: string, gmail: boolean): Error;
/** Connected and logged in, or a clear error (LoginRefused when it's the password). */
export declare function connect(server: ServerRow, cred: Credentials, gmail: boolean, id?: string): Promise<ImapFlow>;
export type CredentialsFor = (a: MailAccount) => Promise<Credentials>;

import { type MailAccount } from "@/db/gmail-db";
import type { Store } from "@/engine/types";
export declare const GOOGLE_MAIL_SCOPE = "https://mail.google.com/";
export declare function googleSignInConfigured(): boolean;
export declare function googleAuthUrl(redirectUri: string, loginHint?: string): string;
/** Adds (or reconnects) the Gmail account Google signed in; returns its address. */
export declare function finishGoogleSignIn(store: Store, code: string, state: string): Promise<string>;
/** A fresh access token for IMAP/SMTP; an expired sign-in marks the account so the owner signs in again. */
export declare function googleAccessToken(a: MailAccount): Promise<string>;
/** Disconnecting: Google forgets the grant. */
export declare function revokeGoogle(a: MailAccount): Promise<void>;

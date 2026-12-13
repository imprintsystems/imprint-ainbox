import type { RawSignal, Store } from "@/engine/types";
export declare const SLACK_USER_SCOPES: string[];
export declare function slackConfigured(): boolean;
/**
 * The desktop app uses Imprint's Slack app: Slack returns to a fixed address on Imprint's relay
 * (SLACK_REDIRECT_URI), which sends the browser on to this computer's inbox. The sign-in happens in the
 * owner's browser (Google refuses to sign in inside an app window), so the callback comes without the
 * window's cookie and is accepted only for a sign-in started here (slackSignInPending).
 */
export declare const slackViaRelay: () => boolean;
/** A sign-in started here, not yet finished, not older than 15 minutes. */
export declare function slackSignInPending(state: string): boolean;
export declare function slackTokenPath(): string;
export declare function slackConnected(): boolean;
export declare function slackStatus(): {
    configured: boolean;
    connected: boolean;
    email: string | null;
    lastSyncAt: number | undefined;
    error: string | undefined;
    expired: boolean;
    viaRelay: boolean;
};
/** Slack forgets the grant, then the token is deleted here (like Gmail's Disconnect). */
export declare function revokeSlack(store: Store): Promise<void>;
export declare function disconnectSlack(): void;
/** `statePrefix`: "l<port>-" through the relay, so it knows which port of this computer to send the browser back to. */
export declare function slackAuthUrl(redirectUri: string, statePrefix?: string): string;
export declare function finishSlackAuth(code: string, state: string): Promise<string>;
export type SlackCall = <T>(method: string, params: Record<string, string>) => Promise<T>;
export declare function slackCaller(store: Store): SlackCall;
export interface SlackUser {
    id: string;
    name: string;
    email?: string;
    bot: boolean;
    /** Their profile photo (72 px, on Slack's image server). */
    avatar?: string;
}
interface SlackMessage {
    ts: string;
    user?: string;
    text?: string;
    subtype?: string;
    bot_id?: string;
    files?: {
        name?: string;
        title?: string;
        mimetype?: string;
        size?: number;
        original_w?: number;
        original_h?: number;
    }[];
}
export declare function slackText(text: string, users: Map<string, SlackUser>): string;
export declare function signalsFromDm(me: string, other: SlackUser, messages: SlackMessage[], users: Map<string, SlackUser>, channel: string): RawSignal[];
export declare function syncSlack(store: Store, force?: boolean): Promise<void>;
/**
 * A group DM (mpim) is one row, like a WhatsApp group: its messages keep their author; it needs the owner
 * only when they are mentioned (see engine/importance.ts groupImportance).
 */
export declare function signalsFromGroupDm(me: string, groupName: string, messages: SlackMessage[], users: Map<string, SlackUser>, channel: string): RawSignal[];
export declare function pullSlack(store: Store, call: SlackCall, me?: string): Promise<void>;
/** Slack's own image servers only: the only addresses GET /api/media?avatar=1 fetches for Slack. */
export declare function isSlackAvatar(url: string): boolean;
export declare function sendSlack(store: Store, to: string, text: string): Promise<void>;
export {};

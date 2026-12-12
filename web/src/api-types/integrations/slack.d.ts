import type { RawSignal, Store } from "@/engine/types";
export declare const SLACK_USER_SCOPES: string[];
export declare function slackConfigured(): boolean;
export declare function slackTokenPath(): string;
export declare function slackConnected(): boolean;
export declare function slackStatus(): {
    configured: boolean;
    connected: boolean;
    email: string | null;
    lastSyncAt: number | undefined;
    error: string | undefined;
    expired: boolean;
};
/** Slack forgets the grant, then the token is deleted here (like Gmail's Disconnect). */
export declare function revokeSlack(store: Store): Promise<void>;
export declare function disconnectSlack(): void;
export declare function slackAuthUrl(redirectUri: string): string;
export declare function finishSlackAuth(code: string, state: string): Promise<string>;
export type SlackCall = <T>(method: string, params: Record<string, string>) => Promise<T>;
export declare function slackCaller(store: Store): SlackCall;
export interface SlackUser {
    id: string;
    name: string;
    email?: string;
    bot: boolean;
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
export declare function sendSlack(store: Store, to: string, text: string): Promise<void>;
export {};

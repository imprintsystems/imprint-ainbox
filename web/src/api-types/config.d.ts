export type BridgeName = "whatsapp" | "linkedin";
export interface InboxSecrets {
    ownerUserId: string;
    ownerPassword: string;
    ownerAccessToken: string;
    backendSecret?: string;
    bridges: Record<BridgeName, {
        appserviceId: string;
        asToken: string;
        provisioningSecret: string;
        url: string;
    }>;
}
export interface InboxConfig {
    inboxId: string;
    matrixUrl: string;
    ownerUserId: string;
    accessToken: string;
    serverName: string;
    backendSecret: string | null;
    bridges: Record<BridgeName, {
        url: string;
        secret: string;
    }>;
    locksDir: string | null;
}
export declare function inboxConfig(): InboxConfig;
/** For tests. */
export declare function setInboxConfig(c: InboxConfig | null): void;
export declare function inboxConfigured(): boolean;
/** Drafts for important chats as they arrive. Off unless IMPRINT_AUTO_DRAFTS=true: drafts come from the reply box's button. */
export declare function autoDrafts(): boolean;
/**
 * A demo inbox (IMPRINT_DEMO=true): made-up chats for showing Imprint, no WhatsApp or LinkedIn bridges.
 * Its WhatsApp and LinkedIn replies stay in Imprint (recorded like a dry run), and both apps show as
 * connected. Gmail and Slack work as usual. Never set this on a real inbox.
 */
export declare function demoInbox(): boolean;

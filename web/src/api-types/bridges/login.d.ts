import type { Store } from "@/engine/types";
import { type BridgeName } from "@/config";
export interface Step {
    login_id?: string;
    type: "display_and_wait" | "cookies" | "user_input" | "complete";
    step_id: string;
    instructions?: string;
    display_and_wait?: {
        type: "qr" | "emoji" | "code" | "nothing";
        data?: string;
    };
    cookies?: {
        url: string;
        fields: {
            id: string;
            required: boolean;
            sources: {
                type: string;
                name: string;
            }[];
            pattern?: string;
        }[];
    };
    complete?: {
        user_login_id?: string;
    };
}
export type LoginView = {
    state: "idle";
} | {
    state: "queued";
    reason: string;
} | {
    state: "starting";
} | {
    state: "qr";
    qr: string;
    instructions?: string;
} | {
    state: "cookies";
    instructions?: string;
} | {
    state: "connected";
    name: string;
} | {
    state: "failed";
    error: string;
};
export declare function prov<T>(store: Store, bridge: BridgeName, method: string, path: string, body?: unknown, timeoutMs?: number): Promise<T>;
export declare function connectedLogins(store: Store, maxAgeMs?: number): Promise<Partial<Record<BridgeName, {
    id: string;
    name: string;
    state?: {
        state_event?: string;
        error?: string;
    };
}[]>>>;
/** Our own remote id per network, so own messages are recognised (see matrix/rooms.ts). */
export declare function ownRemoteIds(store: Store): Promise<Partial<Record<BridgeName, string>>>;
export declare function loginView(bridge: BridgeName): LoginView;
/** Chats still arriving after a login made in this run: no new chat for 3 minutes ends it (as watchImport). */
export declare function importing(bridge: BridgeName, lastNewRoomAt: number): boolean;
export declare function startWhatsApp(store: Store): LoginView;
export declare function cancelLogin(bridge: BridgeName): void;
/** Headers and cookies of a "Copy as cURL" command, names lower-cased. */
export declare function parseCurl(curl: string): Record<string, string>;
/** Fill the bridge's cookie step from pasted cURL headers; throws a readable error when something is missing. */
export declare function cookieFields(step: NonNullable<Step["cookies"]>, headers: Record<string, string>): Record<string, string>;
export declare function connectLinkedIn(store: Store, curl: string): Promise<LoginView>;
export declare function disconnect(store: Store, bridge: BridgeName): Promise<void>;

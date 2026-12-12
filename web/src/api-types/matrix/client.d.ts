import { type Store } from "@/engine/types";
import { type BridgeName } from "@/config";
import { type MatrixEvent, type RoomCache } from "./rooms";
interface SyncState {
    since: string | null;
    filterId?: string;
    /** The FILTER the saved filterId was made from: a changed FILTER makes a new one. */
    filterKey?: string;
    rooms: Record<string, RoomCache>;
}
interface SyncResponse {
    next_batch: string;
    rooms?: {
        join?: Record<string, {
            summary?: {
                "m.heroes"?: string[];
                "m.joined_member_count"?: number;
            };
            state?: {
                events?: MatrixEvent[];
            };
            timeline?: {
                events?: MatrixEvent[];
                limited?: boolean;
            };
        }>;
        invite?: Record<string, {
            invite_state?: {
                events?: MatrixEvent[];
            };
        }>;
        leave?: Record<string, unknown>;
    };
}
/** Everyone in the inbox's bridged rooms, with the groups they are in. */
export declare function knownPeople(): Map<string, {
    name: string;
    groups: string[];
}>;
export declare const matrixStatus: () => {
    running: boolean;
    lastSyncAt: number;
    error: string | undefined;
    rooms: number;
    chats: number;
    lastNewRoomAt: number;
};
export declare function mx<T>(store: Store, method: string, path: string, body?: unknown, timeoutMs?: number): Promise<T>;
/**
 * Send a text into a bridged room, as a quoted reply to `replyTo` (a Matrix event id) if given: the
 * WhatsApp bridge sends it as a WhatsApp reply. Only called through sendChat (guards + DRY_RUN).
 */
export declare function sendText(store: Store, roomId: string, text: string, replyTo?: string): Promise<void>;
/**
 * A photo or file of a chat, from the inbox's Matrix server (authenticated media, Matrix 1.11). With
 * `thumb`, a picture scaled down to fit 800 px when the server makes one, else the file itself.
 */
export declare function matrixMedia(store: Store, mxc: string, thumb?: boolean): Promise<globalThis.Response>;
/** Apply one /sync response. Exported for tests; returns the rooms that produced messages. */
export interface SyncIo {
    join(roomId: string): Promise<void>;
    /** Latest messages of a room, newest first (GET /rooms/{id}/messages?dir=b). */
    messages(roomId: string): Promise<MatrixEvent[]>;
    /** A user's global display name (GET /profile/{id}/displayname). */
    profileName?(userId: string): Promise<string | undefined>;
    /** The owner's own ghosts when known for sure (WhatsApp: from the bridge, see bridges/own.ts). */
    ownGhosts?(): string[];
}
export declare function applySync(store: Store, state: SyncState, resp: SyncResponse, remoteIds: Partial<Record<BridgeName, string>>, io: SyncIo): Promise<string[]>;
/**
 * Group messages read before the owner's own ghost was known (a new inbox: the bridge makes the group
 * rooms before enough one-to-one chats show which ghost is the owner) were kept as someone else's,
 * under the owner's own name. They become the owner's; a group whose last message is the owner's own
 * no longer waits for a reply. Cheap when there is nothing to repair.
 */
export declare function repairOwnMessages(store: Store, ghosts: Set<string>): number;
/** Runs for the life of the process. */
export declare function syncForever(signal: AbortSignal): Promise<void>;
export {};

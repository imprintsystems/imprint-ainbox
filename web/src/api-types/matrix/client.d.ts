import type { Store } from "@/engine/types";
import { type BridgeName } from "@/config";
import { type MatrixEvent, type RoomCache } from "./rooms";
interface SyncState {
    since: string | null;
    filterId?: string;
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
/** Send a text into a bridged room. Only called through sendChat (guards + DRY_RUN). */
export declare function sendText(store: Store, roomId: string, text: string): Promise<void>;
/** Apply one /sync response. Exported for tests; returns the rooms that produced messages. */
export interface SyncIo {
    join(roomId: string): Promise<void>;
    /** Latest messages of a room, newest first (GET /rooms/{id}/messages?dir=b). */
    messages(roomId: string): Promise<MatrixEvent[]>;
    /** A user's global display name (GET /profile/{id}/displayname). */
    profileName?(userId: string): Promise<string | undefined>;
}
export declare function applySync(store: Store, state: SyncState, resp: SyncResponse, remoteIds: Partial<Record<BridgeName, string>>, io: SyncIo): Promise<string[]>;
/** Runs for the life of the process. */
export declare function syncForever(signal: AbortSignal): Promise<void>;
export {};

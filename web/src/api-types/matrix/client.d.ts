import { type Person, type Signal, type Store } from "@/engine/types";
import { type BridgeName } from "@/config";
import { type MatrixEvent, type RoomCache } from "./rooms";
interface SyncState {
    since: string | null;
    filterId?: string;
    /** The FILTER the saved filterId was made from: a changed FILTER makes a new one. */
    filterKey?: string;
    rooms: Record<string, RoomCache>;
    /** When each person's global profile was last asked for their photo (avatars.ts). */
    profiles?: Record<string, number>;
    /** Archive tags seen before their room had anyone (a first import) were dropped: read again, once. */
    archiveRepaired?: boolean;
}
interface SyncResponse {
    next_batch: string;
    account_data?: {
        events?: MatrixEvent[];
    };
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
            account_data?: {
                events?: MatrixEvent[];
            };
            ephemeral?: {
                events?: MatrixEvent[];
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
 * `thumb`, a picture scaled down to fit `size` px (cropped square when small: photos of people) when the
 * server makes one, else the file itself.
 */
export declare function matrixMedia(store: Store, mxc: string, thumb?: boolean, size?: number): Promise<globalThis.Response>;
/** Apply one /sync response. Exported for tests; returns the rooms that produced messages. */
export interface SyncIo {
    join(roomId: string): Promise<void>;
    /** Latest messages of a room, newest first (GET /rooms/{id}/messages?dir=b). */
    messages(roomId: string): Promise<MatrixEvent[]>;
    /** Latest reactions of a room, newest first. */
    reactions?(roomId: string): Promise<MatrixEvent[]>;
    /** A room's whole state (GET /rooms/{id}/state): its members' photos, once. */
    state?(roomId: string): Promise<MatrixEvent[]>;
    /** A user's global photo (GET /profile/{id}/avatar_url). */
    profileAvatar?(userId: string): Promise<string | undefined>;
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
/** Read here: read in WhatsApp/LinkedIn too (the contact sees it as read, as when reading on the phone). */
export declare function readInApp(store: Store, person: Person): Promise<void>;
/** Marked unread here: marked unread in the app too. */
export declare function unreadInApp(store: Store, person: Person): Promise<void>;
/** Archived (or not) here: the same in WhatsApp. LinkedIn's bridge can't archive, so it stays in Imprint there. */
export declare function archiveInApp(store: Store, person: Person, archived: boolean): Promise<void>;
/**
 * React to a WhatsApp or LinkedIn message as the owner, or take the owner's reaction back (key null, or
 * the same emoji again). One reaction per message: a new one replaces the owner's earlier one. Through the
 * guard: sent only with DRY_RUN off, and only the owner's own reaction is ever taken back.
 */
export declare function reactInApp(store: Store, person: Person, sig: Signal, key: string | null): Promise<void>;
/** Fire and forget from the routes: a failure is logged, the owner's action here already happened. */
export declare function toApp(store: Store, what: string, work: Promise<unknown>): void;
/**
 * Once per room (inboxes from before archive sync) and once per start (mutes): the current archive tags
 * and push rules, which an incremental /sync doesn't repeat. A chat archived here but not in WhatsApp is
 * archived there now (Imprint's earlier archive wins once); LinkedIn's stay as they are. Exported for tests.
 */
export declare function readRemoteOnce(store: Store, state: SyncState): Promise<void>;
/** Runs for the life of the process. */
export declare function syncForever(signal: AbortSignal): Promise<void>;
export {};

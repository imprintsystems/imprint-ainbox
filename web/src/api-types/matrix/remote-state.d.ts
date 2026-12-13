import type { Person, Store } from "@/engine/types";
import type { MatrixEvent } from "./rooms";
/** Account data and receipts carry only a type and content. */
export type Ev = Pick<MatrixEvent, "type" | "content">;
export declare const ARCHIVE_TAG = "m.lowpriority";
/** What we last saw of a room's remote state (kept with the room cache, so only changes count). */
export interface RemoteRoomState {
    archived?: boolean;
    markedUnread?: boolean;
}
/** Everything a person can be routed by. */
export declare const routeKeys: (p: Person) => string[];
export declare function personOfRoom(store: Store, roomId: string): Person | undefined;
/** The person's WhatsApp or LinkedIn room (on `only` that app, when given), and which app it is. */
export declare function roomOf(store: Store, person: Person, only?: "whatsapp" | "linkedin"): {
    roomId: string;
    app: "whatsapp" | "linkedin";
} | undefined;
/** A room's account data from /sync: archive and "marked unread". Returns what changed, for the log. */
export declare function applyRoomAccountData(store: Store, roomId: string, seen: RemoteRoomState, events: Ev[]): string[];
/** The owner's read receipts in a room (ephemeral m.receipt): read here up to that message. */
export declare function applyReceipts(store: Store, roomId: string, owner: string, events: Ev[]): boolean;
/** Rooms silenced by the owner's push rules: a room rule, or an override for one room, that doesn't notify. */
export declare function mutedRooms(pushRules: unknown): Set<string>;
/** The owner's mutes changed: each WhatsApp/LinkedIn person follows their room. */
export declare function applyMutes(store: Store, muted: Set<string>): string[];
export declare function logRemote(store: Store, changes: string[]): void;

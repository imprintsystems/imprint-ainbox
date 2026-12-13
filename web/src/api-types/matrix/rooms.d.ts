import type { RawSignal } from "@/engine/types";
import type { BridgeName } from "@/config";
export interface MatrixEvent {
    type: string;
    event_id: string;
    sender: string;
    origin_server_ts: number;
    state_key?: string;
    content: Record<string, unknown>;
    unsigned?: Record<string, unknown>;
    /** m.room.redaction in room versions before 11 (11 has it in content). */
    redacts?: string;
}
export interface RoomCache {
    channel?: BridgeName;
    dm?: boolean;
    /** Its recent messages were read once (catch-up for rooms recognised as a chat later). */
    read?: boolean;
    /** Its recent messages were read by a version that keeps photos, files and quoted replies. */
    media?: boolean;
    /** Room name (groups). */
    name?: string;
    /** The room's picture (m.room.avatar): a group's photo; in a DM the bridge sets the contact's. */
    avatar?: string;
    members: Record<string, string>;
    /** Members' photos in this room (mxc), where they have one. */
    avatars?: Record<string, string>;
    /** Its whole state was read once (inboxes from before photos: avatars). */
    stateRead?: boolean;
    heroes?: string[];
    joinedCount?: number;
    /** What the owner did in the app itself, last seen (archive, marked unread): remote-state.ts. */
    remote?: {
        archived?: boolean;
        markedUnread?: boolean;
    };
    /** Its archive state was read once (inboxes from before archive sync). */
    remoteRead?: boolean;
    /** Its latest reactions were read once (inboxes from before reactions: matrix/reactions.ts). */
    reactionsRead?: boolean;
}
export declare function decodeLocalpart(s: string): string;
/** "@whatsapp_33612345678:x" -> { bridge: "whatsapp", remoteId: "33612345678" }; bots and others -> null. */
export declare function ghostOf(userId: string, server: string): {
    bridge: BridgeName;
    remoteId: string;
} | null;
export declare const isBridgeBot: (userId: string, server: string) => boolean;
/** Keep the room cache current from state events (state block and timeline). */
export declare function applyState(room: RoomCache, events: MatrixEvent[], server: string): void;
export interface Own {
    /** Our login id per network (WhatsApp: phone digits; LinkedIn: member id). */
    remoteIds: Partial<Record<BridgeName, string>>;
    /** Our own ghosts, learned from the rooms (see ownGhostsOf). */
    ghosts?: Set<string>;
}
export declare function isOwn(userId: string, server: string, own: Own): boolean;
/**
 * Our own ghost is in every DM portal of a network; each contact is in one (or a few). A ghost in more
 * than half of at least 3 DM rooms is us. With fewer DM rooms, only the login id match applies.
 */
export declare function ownGhostsOf(rooms: Iterable<RoomCache>, server: string): Set<string>;
/** The other person of a DM portal, or null for groups, management rooms and unknown rooms. */
export declare function otherOf(room: RoomCache, server: string, own: Own): string | null;
export interface ChatRead {
    channel: BridgeName;
    /** The key replies are addressed to: phone, LinkedIn id, or "whatsapp-lid-<n>" for hidden numbers. */
    route: string;
    signals: RawSignal[];
}
/** Who the other person of a DM portal is, and the keys the engine knows them by. */
export declare function contactOf(room: RoomCache, server: string, own: Own): {
    other: string;
    channel: BridgeName;
    name: string | undefined;
    phone: string | undefined;
    linkedin: string | undefined;
    whatsapp: string | undefined;
    route: string;
} | null;
/** A bridged group: not a DM, and at least one other ghost of its network in it (management rooms have none). */
export declare function groupOf(roomId: string, room: RoomCache, server: string, own: Own): {
    channel: BridgeName;
    name: string;
    route: string;
} | null;
/** Group messages: authors, and whether a message mentions the owner or replies to the owner's message. */
export declare function signalsFromGroup(roomId: string, room: RoomCache, timeline: MatrixEvent[], opts: {
    owner: string;
    server: string;
    own: Own;
    since: number;
    isOwnEvent: (eventId: string) => boolean;
}): ChatRead | null;
export declare function signalsFromRoom(roomId: string, room: RoomCache, timeline: MatrixEvent[], opts: {
    owner: string;
    server: string;
    own: Own;
    since: number;
}): ChatRead | null;
/**
 * A message event as text, media and the message it quotes; null for what is not a message (edits,
 * deleted messages, notices, polls...). Media (bridges run without encryption, so `url` is a plain
 * mxc:// URL): per Matrix, `body` is a caption when `filename` is given and differs from it, else the
 * file's name. A message with no caption gets words that name its media ("📷 Photo") as its text.
 */
export declare function readMessage(ev: MatrixEvent): Pick<RawSignal, "text" | "media" | "mediaText" | "replyTo"> | null;
/** Replies carry the quoted message as "> <@user> text" lines first. */
export declare function stripReplyFallback(body: string): string;
/** A reaction: the message it is on (Matrix event id) and its emoji; null for anything else. */
export declare function readReaction(ev: MatrixEvent): {
    target: string;
    key: string;
} | null;
/** The event a redaction removes (a reaction taken back, a message deleted); null for anything else. */
export declare function redactedBy(ev: MatrixEvent): string | null;

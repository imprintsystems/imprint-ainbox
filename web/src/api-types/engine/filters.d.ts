import type { CardView } from "./view";
import type { ChatFilter, SavedFilter, Store } from "./types";
/** Only the known fields, with the right types; anything else is dropped. */
export declare function cleanFilter(store: Store, raw: unknown): ChatFilter;
export declare function isEmptyFilter(f: ChatFilter): boolean;
/** Every condition holds: all labels, any of the channels, unread, needs reply, and every word somewhere in the chat. */
export declare function matchesFilter(c: CardView, f: ChatFilter): boolean;
/** Chats in the inbox (not archived or snoozed unless asked) that match, newest first. */
export declare function filterChats(chats: CardView[], f: ChatFilter, opts?: {
    archived?: boolean;
}): CardView[];
export declare function saveFilter(store: Store, name: unknown, raw: unknown): SavedFilter;
export declare function updateFilter(store: Store, filterId: unknown, change: {
    name?: unknown;
    filter?: unknown;
}): SavedFilter;
export declare function deleteFilter(store: Store, filterId: unknown): void;

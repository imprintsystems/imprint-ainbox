import type { Store } from "@/engine/types";
import { type MatrixEvent } from "./rooms";
/** The same emoji with or without the emoji-style mark (WhatsApp sends "👍️", pickers "👍"). */
export declare const sameEmoji: (a: string, b: string) => boolean;
/** Who sent an event, as the room knows them. */
export type Who = (sender: string) => {
    own: boolean;
    author?: string;
};
/** Apply a room's reactions and removals to the messages they are on. Returns how many changed. */
export declare function applyReactions(store: Store, events: MatrixEvent[], who: Who): number;
export declare function isReactionKey(key: unknown): key is string;

import type { Person, Store } from "./types";
/** names: also LinkedIn people with the same full name (to show, never to share). */
export declare function linkedPeople(store: Store, person: Person, opts?: {
    names?: boolean;
}): Person[];
/**
 * A newly met person takes what their linked people already share. Their scope too when it is the same
 * someone on another app (WhatsApp after a work email is still work); not across the owner's own Gmail
 * accounts, where a personal and a work account are the owner's own split.
 */
export declare function shareFromLinked(store: Store, person: Person): void;
/** The owner marked one of them important or Other: all of them. */
export declare function shareImportance(store: Store, person: Person): void;
/** A CRM record attached to one: the linked work people too (personal contacts never reach the CRM). */
export declare function shareCrm(store: Store, person: Person): void;

import type { Channel, Loop, Person, RawSignal, Store } from "./types";
export declare function normPhone(p: string): string;
export declare function normLinkedin(u: string): string;
/** The app a channel's messages are a conversation on; none for Calendar and Granola. */
export declare function appOf(channel: Channel): Person["app"];
/** A display name that is really a phone number, an email address or nothing ("Unknown"). */
export declare function looksUnnamed(name: string): boolean;
export declare function resolvePerson(store: Store, signal: RawSignal): Person;
/** Drop sends recorded twice before echoes were recognised (once, at start; cheap when there are none). */
export declare function dropEchoedSends(store: Store): number;
export type IngestOutcome = "duplicate" | "never" | "dropped" | "appended" | "created" | "handled";
export declare function ingest(store: Store, signal: RawSignal): {
    outcome: IngestOutcome;
    loop?: Loop;
};

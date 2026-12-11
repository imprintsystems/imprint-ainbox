import type { Followup, Loop, Person, Store } from "./types";
export declare function dueFrom(saidAt: number, text: string): number;
export declare function detectPromise(text: string): string | null;
export declare function scanChatByRules(store: Store, person: Person): void;
export declare function tidyTitle(title: string, quote: string): string;
export type Extracted = {
    quote: string;
    title: string;
    due_in_days?: number;
};
export declare function extractPromises(person: Person, lines: string[]): Promise<Extracted[] | null>;
export declare function scanChat(store: Store, person: Person, extract?: typeof extractPromises): Promise<void>;
export declare function openFollowups(store: Store, personId?: string): Followup[];
export declare function surfaceDue(store: Store): Loop[];
export declare function closeFollowup(store: Store, followupId: string): void;
export declare function closeFollowupsForLoop(store: Store, loop: Loop): void;

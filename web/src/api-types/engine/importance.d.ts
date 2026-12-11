import { type Judgment } from "./judgments";
import type { Loop, Person, Signal, Store } from "./types";
export type SignalKey = "relationship" | "crm" | "close" | "you_start" | "promise" | "ask" | "low_signal" | "nothing_asked" | "stale" | "never_replied" | "kind" | "bulk";
export interface Hit {
    key: SignalKey;
    weight: number;
    label: string;
}
export interface Importance {
    important: boolean;
    reason: string;
    by: "you" | "imprint";
    hits: Hit[];
}
export declare const THRESHOLD = 3;
export declare function relationshipFrom(facts: string[]): string | null;
export declare function askFromJudgment(j: Judgment, texts: string[]): Hit | null;
export { readAsk } from "./asks";
export declare function behaviour(chat: Signal[]): {
    sent: number;
    replies: number;
    medianReplyMs: number | null;
    starts: number;
};
export declare function weightOf(store: Store, key: SignalKey, base: number): number;
export declare function promiseOvertaken(store: Store, loop: Loop): boolean;
export declare function autoImportance(store: Store, person: Person, loop?: Loop | null, t?: number): Importance;
export declare function importanceOf(store: Store, person: Person, loop?: Loop | null, t?: number): Importance;
export declare function setImportance(store: Store, person: Person, to: "important" | "other", loop?: Loop | null, t?: number): string | null;
export declare function refreshMemory(store: Store, person: Person, look: (name: string) => Promise<{
    claim: string;
}[]>, connected: () => boolean | null, t?: number): Promise<void>;

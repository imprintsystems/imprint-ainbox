import { type OwnChannel } from "./executor";
import type { Person, Signal, Store, WhyItem } from "./types";
export type AssistAction = "draft" | "catchup" | "loose_ends";
export declare const ASSIST_ACTIONS: AssistAction[];
/** Model calls a day for the three actions together (shared with on-demand drafts). */
export declare const ASSISTS_PER_DAY = 200;
/** The longest rough note the reply box passes on as the owner's intent. */
export declare const INTENT_MAX = 2000;
export type AssistResult = {
    action: "draft";
    channel: OwnChannel;
    text: string;
    why: WhyItem[];
    fromIntent: boolean;
} | {
    action: "catchup";
    scope: "unread" | "recent";
    count: number;
    points: string[];
    by: "model" | "rules";
} | {
    action: "loose_ends";
    you: string[];
    them: string[];
    by: "model" | "rules";
};
/** What the model is told when the owner typed a rough note: their points, in their words, written out. */
export declare function intentInstruction(me: string, intent: string): string;
/** rules: false writes the draft without the owner's learned writing rules (to compare, in the demo). */
export declare function assist(store: Store, person: Person, action: AssistAction, opts?: {
    channel?: string;
    intent?: string;
    rules?: boolean;
}): Promise<AssistResult>;
/** Without a model: who wrote how much, what they asked, and their latest words. */
export declare function catchUpByRules(store: Store, person: Person, scope: "unread" | "recent", messages: Signal[]): string[];
/**
 * Without a model: open promises and asks Imprint tracks, a promise in the owner's latest message
 * (nothing they wrote since can have delivered it), and a question still unanswered on either side.
 */
export declare function looseEndsByRules(store: Store, person: Person, chat: Signal[]): {
    you: string[];
    them: string[];
};
export declare function isAssistAction(x: unknown): x is AssistAction;

import { addRule } from "@/integrations/imprint";
import type { Channel, Lens, Person, Store, WhyItem } from "./types";
export declare function rulesFor(store: Store, person: Person): Lens[];
export declare function parseDraft(out: string): {
    message: string;
    rules: number[];
    facts: number[];
};
export declare function usualLength(store: Store, person: Person): {
    usual: number;
    most: number;
    n: number;
} | null;
export declare function tooLong(body: string, len: {
    usual: number;
    most: number;
} | null): boolean;
export interface ContextDraft {
    body: string;
    why: WhyItem[];
    citedLensId?: string;
}
/** keepAll: the instruction carries the owner's own points (a rough note), so a long draft is not cut down to one point. */
export declare function draftWithContext(store: Store, person: Person, instruction: string, channel: Channel, opts?: {
    keepAll?: boolean;
    rules?: boolean;
}): Promise<ContextDraft | null>;
export type RuleExtract = (before: string, after: string, person: Person) => Promise<{
    title: string;
    rule: string;
} | null>;
export declare const extractRule: RuleExtract;
export declare function editIsMeaningful(before: string, after: string): boolean;
/**
 * After the owner sent a message that began as an Imprint draft: learn the habit their changes show.
 * Not from a rewrite (they cleared the draft and wrote their own: nothing of it was edited), not in sample
 * or demo inboxes, and never in the way of the send (a failed model call learns nothing).
 */
export declare function learnFromSentDraft(store: Store, person: Person, draft: string, sent: string, channel: Channel, extract?: RuleExtract, record?: typeof addRule): Promise<Lens | null>;
/** When less than this share of the shorter text's words are in the other, the owner wrote their own message: not an edit. */
export declare const REWRITE_BELOW = 0.3;
export declare function learnRuleFromEdit(store: Store, person: Person, before: string, after: string, channel: Channel, extract?: RuleExtract, record?: (statement: string, context: string) => Promise<boolean>): Promise<Lens | null>;

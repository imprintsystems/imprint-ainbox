import { type SortingChoice } from "@/settings/providers";
import type { Person, Role, Store } from "./types";
export declare const NOUL_YES = 0.7;
export declare const NOUL_NO = 0.3;
export declare const JUDGED_PER_DAY = 100;
export type Yes = "yes" | "no" | "unsure";
export type Urgency = "can_wait" | "this_week" | "today";
export declare const KINDS: Record<Role, Record<string, string>>;
export interface Judgment {
    key: string;
    at: number;
    asks: Yes;
    work: Yes;
    bulk: Yes;
    smallTalk: Yes;
    promise: Yes;
    urgency: Urgency;
    kind: string | null;
    raw: Record<string, number>;
    /** "patterns": TypeSafe was not asked because the patterns were confident (asks.ts, confidentRead). */
    by?: "typesafe" | "patterns";
    /** Which sorter was on (AINBOX_TYPESAFE) when this was made: switching sorter sorts again. */
    mode?: SortingMode;
}
export type SortingMode = "live" | "local" | "subscription" | "codex" | "mock" | "off";
type Answer = {
    type: "noul";
    noul: number;
} | {
    type: "choice";
    choice: string;
    probabilities: Record<string, number>;
} | {
    type: "score";
    score: number;
    probabilities: Record<string, number>;
};
export type Ask = (body: TypeSafeRequest) => Promise<Record<string, Answer>>;
export interface TypeSafeRequest {
    model: string;
    state: Record<string, unknown>;
    questions: Record<string, {
        type: "noul" | "choice" | "score";
        instructions: string;
        criteria?: unknown;
    }>;
}
/** How many conversations the patterns sorted without asking TypeSafe (since start). */
export declare const patternsSorted: () => number;
export declare function judgmentKey(store: Store, person: Person): string | null;
export declare function freshJudgment(store: Store, person: Person): Judgment | null;
export declare function buildRequest(store: Store, person: Person): TypeSafeRequest;
export declare function readAnswers(key: string, at: number, a: Record<string, Answer>): Judgment;
/**
 * Who sorts: the owner's choice in the app, else the environment (settings/providers.ts).
 * "live" is TypeSafe; "local" a model server, "subscription" Claude Code and "codex" Codex answering the
 * same typed questions.
 */
export declare function typesafeMode(c?: SortingChoice): SortingMode;
/** Who answers the typed questions for this sorting mode (null: the inbox's own rules). */
export declare function askFor(mode?: SortingMode): Ask | null;
/** The TypeSafe model asked (jev). */
export declare function typesafeModel(): string;
/** The typed questions TypeSafe gets, as one prompt for your own model; its JSON goes back into TypeSafe's answer shapes. */
export declare function localPrompt(body: TypeSafeRequest): {
    system: string;
    user: string;
};
export declare function readLocal(body: TypeSafeRequest, text: string): Record<string, Answer>;
/** Your own server answers instead of TypeSafe (AINBOX_TYPESAFE=local). */
export declare const localAsk: Ask;
/** Claude Code or Codex with the owner's own login answers, like a model server would. */
export declare const cliAsk: Ask;
export declare function lastTypeSafeRequest(): {
    at: number;
    request: TypeSafeRequest;
    error?: string;
} | null;
export declare const liveAsk: Ask;
export declare const mockAsk: Ask;
export declare function useQuota(store: Store, what: "judged" | "drafts", max: number): boolean;
export declare function judge(store: Store, person: Person, ask?: Ask | null): Promise<Judgment | null>;
export declare function judgeAll(store: Store, people: Person[], ask?: Ask | null): Promise<void>;
export {};

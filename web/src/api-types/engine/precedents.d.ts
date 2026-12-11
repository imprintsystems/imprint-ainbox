import type { Artifact, Domain, Lens, Payload, Person, Scope, Store, TransformKey } from "./types";
export declare function applyTransform(key: TransformKey, kind: Artifact["kind"], payload: Payload): Payload;
export declare function citationFor(lens: Lens): string;
export declare function applyLenses(store: Store, person: Person, artifact: Artifact): void;
interface Judgment {
    domain: Domain;
    ruleKey: string;
    title: string;
    instruction: string;
    transform?: TransformKey;
    policy: boolean;
}
export declare function detectJudgments(kind: Artifact["kind"], draft: Payload, final: Payload): Judgment[];
export declare function learnFromEdit(store: Store, person: Person, artifact: Artifact, final: Payload, source?: "edit_diff" | "shadow_diff" | "offer_pair"): string | null;
export declare function learnFromClarify(store: Store, person: Person, question: string, answer: string, rule: {
    title: string;
    instruction: string;
}): Lens | null;
export declare function refreshOpenDrafts(store: Store, scope: Scope): void;
export {};

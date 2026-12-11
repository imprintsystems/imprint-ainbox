import { type StoredMessage } from "./gmail-db";
export declare const isUserLabel: (id: string) => boolean;
export declare function setLabelNames(account: string, labels: {
    id: string;
    name: string;
}[]): void;
export declare function labelNames(account: string): {
    id: string;
    name: string;
}[];
export declare function recentMessages(account: string, limit: number): StoredMessage[];
export declare function messagesById(account: string, ids: string[]): StoredMessage[];
export declare function vectors(account: string, ids: string[]): Map<string, Float32Array>;
export declare function saveVectors(account: string, vecs: Map<string, number[]>): void;
export interface StoredModel {
    labelId: string;
    weights: number[];
    bias: number;
    positives: number;
    negatives: number;
    loss: number | null;
    trainedAt: number;
}
export declare function saveModel(account: string, m: StoredModel): void;
export declare function models(account: string): StoredModel[];
export declare function addAuto(account: string, id: string, labelId: string, prob: number, by: "model" | "jev"): void;
/** Imprint labelled this mail with this label (model or jev). */
export declare function autoLabelled(account: string, id: string, labelId: string): boolean;
export interface LabelWrite {
    id: string;
    labelId: string;
    present: boolean;
    attempts: number;
}
/** The newest decision for a message's label wins (a correction replaces a pending auto label). */
export declare function queueWrite(account: string, id: string, labelId: string, present: boolean): void;
export declare function pendingWrites(account: string, limit: number): LabelWrite[];
export declare function writeDone(account: string, w: LabelWrite, state: "written" | "gone" | "failed" | "pending"): void;
export declare function writeCounts(account: string): {
    pending: number;
    failed: number;
    written: number;
};
/** This change in Gmail is Imprint's own write coming back, not the owner relabelling. */
export declare function isOwnWrite(account: string, id: string, labelId: string, present: boolean): boolean;
export declare function wasAutoLabelled(account: string, id: string): boolean;
/** The owner's decision. Made in the app, it also goes to Gmail; made in Gmail (write = false), it is already there. */
export declare function setOverride(account: string, id: string, labelId: string, present: boolean, write?: boolean): void;
export declare function addTeach(account: string, id: string, labelId: string, present: boolean): void;
export interface ShownLabel {
    id: string;
    name: string;
    /** Put there by Imprint (model or jev), not by the owner or their Gmail filters. */
    auto: boolean;
}
/**
 * The labels to show on these messages: their Gmail labels (the owner's own), plus Imprint's, with the
 * owner's corrections in the app applied last.
 */
export declare function shownLabels(account: string, msgs: Pick<StoredMessage, "id" | "labels">[]): Record<string, ShownLabel[]>;
/**
 * Training examples for one label among these messages: the owner's Gmail labels and app corrections
 * (weight 1), jev's teaching answers (weight 0.5). Imprint's own labels never teach (no self-reinforcing).
 */
export declare function examplesFor(account: string, msgs: Pick<StoredMessage, "id" | "labels">[], labelId: string): {
    id: string;
    y: 0 | 1;
    w: number;
}[];
export interface LabelState {
    corrections: number;
    trainedAt?: number;
    labelsAt?: number;
    jevDay?: string;
    jevTeach: number;
    jevUnsure: number;
    error?: string;
}
export declare function labelState(account: string): LabelState;
export declare function patchState(account: string, patch: Partial<LabelState>): void;
/**
 * Another embedding model gives vectors that don't compare with the old ones (often not even the same
 * length): forget every vector and model, and train again from the owner's labels at the next tick.
 */
export declare function forgetVectors(): void;

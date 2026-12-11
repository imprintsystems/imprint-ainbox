import type { Artifact, Payload } from "./types";
export declare function isMessage(a: Pick<Artifact, "kind">): boolean;
export declare function textOf(kind: Artifact["kind"], p: Payload): string;
export declare function withText(kind: Artifact["kind"], p: Payload, text: string): Payload;
export declare function mapSentences(text: string, keep: (sentence: string) => boolean): string;
export declare function similarity(a: string, b: string): number;
/** How much of the shorter text's words appear in the longer one (0..1): a cut-down draft still scores high. */
export declare function overlap(a: string, b: string): number;
export declare const WEEKDAYS: string[];
export declare function weekdaysIn(text: string): string[];
export declare function euro(n: number): string;
export declare const DISCOUNT: RegExp;
export declare const HOURLY: RegExp;
export declare function plainText(text: string): string;

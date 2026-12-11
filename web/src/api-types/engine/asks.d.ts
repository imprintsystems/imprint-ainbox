export interface AskHit {
    key: "ask" | "low_signal" | "nothing_asked";
    weight: number;
    label: string;
}
export declare const ASK: RegExp;
export declare const ASKS: [RegExp, number, string][];
/** The best reading of their messages since our last one. */
export declare function readAsk(texts: string[]): AskHit | null;
/**
 * Cases the patterns get right on their own, so no conversation text needs to leave for TypeSafe:
 * only reactions, emoji, laughs or links; or a real question ("?") about money, a date, a document or a
 * decision. Everything else (indirect asks, work or personal, kind of conversation) goes to TypeSafe.
 */
export declare function confidentRead(texts: string[]): AskHit | null;

import { type Ask } from "@/engine/judgments";
import type { Store } from "@/engine/types";
export declare const LABEL_MIN = 10;
export declare const TEACH_MIN = 3;
export declare const RETRAIN_AFTER = 5;
export declare const APPLY: () => number;
export declare const UNSURE: () => number;
export declare const labellingOn: () => boolean;
/** jev for labels: live TypeSafe, a keyword stand-in in mock mode, or nothing. */
export declare function labelAsk(): Ask | null;
export declare function trainAccount(store: Store, account: string, ask?: Ask | null): Promise<void>;
/** New mail from the change check. Returns the labels applied, per message. */
export declare function classifyNew(store: Store, account: string, ids: string[], ask?: Ask | null): Promise<Record<string, string[]>>;
/**
 * A label changed in Gmail. Imprint's own writes coming back are ignored. On mail Imprint labelled, the
 * owner's change is a correction: removing (or keeping by re-adding) one of Imprint's labels is recorded as
 * the owner's decision for that label, so it teaches and is not written back.
 */
export declare function noteGmailRelabel(account: string, id: string, labelId?: string, present?: boolean): void;
/** The owner added or removed a label in the app. */
export declare function correctInApp(account: string, id: string, labelId: string, present: boolean): void;
/** From the 10 s loop: train when due (daily, or after RETRAIN_AFTER corrections), once the import has enough mail. */
export declare function labelTick(store: Store, account: string): void;
/** For tests. */
export declare function labelRunsSettled(): Promise<void>;
/** For /api/state: per account, what the labeller knows. */
export declare function labelStatus(account: string): {
    on: false;
    learned?: undefined;
    labels?: undefined;
    trainedAt?: undefined;
    error?: undefined;
    writes?: undefined;
} | {
    on: true;
    learned: number;
    labels: number;
    trainedAt: number | undefined;
    error: string | undefined;
    writes: {
        pending: number;
        failed: number;
        written: number;
    };
};

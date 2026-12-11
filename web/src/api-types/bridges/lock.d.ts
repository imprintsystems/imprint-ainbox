export declare const STALE_MS: number;
export type LockState = {
    held: true;
} | {
    held: false;
    by: string;
    since: number;
};
export declare function tryLock(dir: string | null, inbox: string, now?: number): LockState;
export declare function unlock(dir: string | null, inbox: string): void;

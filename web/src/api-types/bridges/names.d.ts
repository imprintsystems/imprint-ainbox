export declare function savedNames(): Record<string, string>;
/** For tests. */
export declare function setSavedNames(names: Record<string, string>, aliases?: Record<string, string>): void;
/** The name the person set for themselves, for any of these keys ("+4179…", "whatsapp-lid-…"). */
export declare function aliasOf(keys: string[]): string | undefined;
/** The saved name for any of these keys ("+4179…", "whatsapp-lid-…"). */
export declare function savedNameOf(keys: string[]): string | undefined;

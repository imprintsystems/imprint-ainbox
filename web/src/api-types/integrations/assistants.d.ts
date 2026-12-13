export type Assistant = "claude" | "codex";
export interface AssistantStatus {
    found: boolean;
    /** Signed in with the owner's account; null when the program couldn't say. */
    signedIn: boolean | null;
    path?: string;
    version?: string;
}
/** The program to run: the one the owner named, else the first found. */
export declare function findAssistant(which: Assistant, named?: string): string | null;
export declare function assistantStatus(which: Assistant, named?: string): Promise<AssistantStatus>;

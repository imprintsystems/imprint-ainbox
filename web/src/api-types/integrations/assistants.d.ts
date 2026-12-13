export type Assistant = "claude" | "codex";
export interface AssistantStatus {
    found: boolean;
    /** Signed in with the owner's account; null when the program couldn't say. */
    signedIn: boolean | null;
    path?: string;
    version?: string;
    /** Found, but it doesn't start (why, in the program's words). */
    problem?: string;
}
/** How to start one: the program, or the Node.js that runs it (a script and no `node` on the PATH). */
export interface Launch {
    path: string;
    command: string;
    args: string[];
    env: NodeJS.ProcessEnv;
}
export declare const runLaunch: (l: Launch, args: string[], timeout?: number) => Promise<{
    ok: boolean;
    out: string;
    err: string;
}>;
/** The last line a program wrote about its failure, short. */
export declare const why: (text: string) => string;
/** How to run it, or null when no copy starts. */
export declare function findAssistant(which: Assistant, named?: string): Promise<Launch | null>;
/** Look again (after a failure: it may have been updated, moved or signed in since). */
export declare const forgetAssistants: () => void;
export declare function assistantStatus(which: Assistant, named?: string): Promise<AssistantStatus>;

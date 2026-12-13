/** Anything with an OpenAI-style API: Ollama, llama.cpp, vLLM, LM Studio, our hosted model... */
export interface OpenAiServer {
    url: string;
    apiKey?: string;
    model?: string;
}
export type DraftsChoice = {
    kind: "off";
} | {
    kind: "anthropic";
    apiKey: string;
    model?: string;
} | {
    kind: "claude-cli";
    model?: string;
    bin?: string;
} | {
    kind: "codex-cli";
    model?: string;
    bin?: string;
} | ({
    kind: "openai";
} & OpenAiServer) | {
    kind: "mock";
};
export type SortingChoice = {
    kind: "off";
} | {
    kind: "typesafe";
    apiKey: string;
    url?: string;
    model?: string;
} | {
    kind: "claude-cli";
    model?: string;
    bin?: string;
} | {
    kind: "codex-cli";
    model?: string;
    bin?: string;
} | ({
    kind: "openai";
} & OpenAiServer) | {
    kind: "mock";
};
/** tei: text-embeddings-inference's /embed. openai: /v1/embeddings (Ollama, vLLM, OpenAI...). */
export type EmbeddingsChoice = {
    kind: "off";
} | {
    kind: "tei";
    url: string;
} | ({
    kind: "openai";
} & OpenAiServer);
export interface Providers {
    drafts: DraftsChoice;
    sorting: SortingChoice;
    embeddings: EmbeddingsChoice;
}
export type Task = keyof Providers;
export declare const TASKS: Task[];
export declare function providers(): Providers;
export declare const draftsChoice: () => DraftsChoice;
export declare const sortingChoice: () => SortingChoice;
export declare const embeddingsChoice: () => EmbeddingsChoice;
/** Changes when the embedding model changes: vectors from two models never mix. */
export declare function embeddingsIdentity(c?: EmbeddingsChoice): string;
/**
 * Check and tidy a choice sent by the app. A key left out (the app never gets keys back) keeps the
 * saved key of the same kind. Returns the error to show, or the clean choice.
 */
export declare function cleanChoice(task: Task, raw: unknown, previous: Providers[Task]): {
    error: string;
} | {
    choice: Providers[Task];
};
/** Save the owner's choice for one task; null puts the task back on the environment's default. */
export declare function saveChoice(task: Task, choice: Providers[Task] | null): void;
/** For tests. */
export declare function resetProviders(): void;
/** What the app may see: never a key, only whether one is set; and where the choice comes from. */
export declare function providersView(): Record<Task, Record<string, unknown> & {
    kind: string;
    from: "app" | "environment";
}>;

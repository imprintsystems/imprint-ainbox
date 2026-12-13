import type { OpenAiServer } from "@/settings/providers";
export declare const llmConfigured: () => boolean;
export interface ChatMessage {
    role: "system" | "user" | "assistant";
    content: string;
}
/** base + /v1/<path>, whether or not the address already ends in /v1. */
export declare function v1(url: string, path: string): string;
/** Some models (Qwen3...) put their reasoning in <think> tags inside the answer. */
export declare function stripThinking(text: string): string;
export declare function llmChat(messages: ChatMessage[], opts: {
    maxTokens: number;
    json?: boolean;
    temperature?: number;
}, server?: OpenAiServer | null): Promise<string | null>;
/** The models a server offers (/v1/models), to pick one instead of typing its name. Null: no answer. */
export declare function listModels(server: {
    url: string;
    apiKey?: string;
}, timeoutMs?: number): Promise<string[] | null>;
/** The ones answering next to this inbox, with their models (a quick look: they answer at once or not at all). */
export declare function nearbyServers(): Promise<{
    name: string;
    url: string;
    models: string[];
}[]>;

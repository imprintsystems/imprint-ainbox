import { type DraftsChoice } from "@/settings/providers";
/**
 * Who writes drafts, promises and learned rules: the owner's choice in the app, else the environment
 * (settings/providers.ts). The short names are what the app shows.
 */
export declare function drafter(c?: DraftsChoice): "subscription" | "codex" | "api" | "local" | "mock" | "off";
export declare function complete(system: string, user: string, maxTokens: number, c?: DraftsChoice): Promise<string | null>;
export declare const assistantProblem: () => string | null;

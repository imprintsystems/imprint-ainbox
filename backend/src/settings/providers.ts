// Who does the model work, chosen per task by the owner (Memory → Models):
//   drafts      drafts, promises and learned rules
//   sorting     what each conversation needs (TypeSafe's typed questions, or your own model, Claude Code or Codex answering them)
//   embeddings  vectors for learned Gmail labels
// A choice saved in the app wins; without one, the environment variables decide, as before
// (ANTHROPIC_API_KEY, LLM_URL, TYPESAFE_API_KEY, EMBEDDINGS_URL, AINBOX_DRAFTS, AINBOX_TYPESAFE).
import { kvGet, kvSet } from "@/db/persist";

/** Anything with an OpenAI-style API: Ollama, llama.cpp, vLLM, LM Studio, our hosted model... */
export interface OpenAiServer {
  url: string;
  apiKey?: string;
  model?: string;
}

export type DraftsChoice =
  | { kind: "off" }
  | { kind: "anthropic"; apiKey: string; model?: string }
  | { kind: "claude-cli"; model?: string; bin?: string }
  | { kind: "codex-cli"; model?: string; bin?: string }
  | ({ kind: "openai" } & OpenAiServer)
  | { kind: "mock" };

export type SortingChoice =
  | { kind: "off" }
  | { kind: "typesafe"; apiKey: string; url?: string; model?: string }
  | { kind: "claude-cli"; model?: string; bin?: string }
  | { kind: "codex-cli"; model?: string; bin?: string }
  | ({ kind: "openai" } & OpenAiServer)
  | { kind: "mock" };

/** tei: text-embeddings-inference's /embed. openai: /v1/embeddings (Ollama, vLLM, OpenAI...). */
export type EmbeddingsChoice = { kind: "off" } | { kind: "tei"; url: string } | ({ kind: "openai" } & OpenAiServer);

export interface Providers {
  drafts: DraftsChoice;
  sorting: SortingChoice;
  embeddings: EmbeddingsChoice;
}
export type Task = keyof Providers;
export const TASKS: Task[] = ["drafts", "sorting", "embeddings"];

const KINDS: Record<Task, string[]> = {
  drafts: ["off", "anthropic", "claude-cli", "codex-cli", "openai", "mock"],
  sorting: ["off", "typesafe", "claude-cli", "codex-cli", "openai", "mock"],
  embeddings: ["off", "tei", "openai"],
};

// ---- from the environment (the defaults)

const env = (k: string) => process.env[k]?.trim() || undefined;

function envServer(): (OpenAiServer & { kind: "openai" }) | null {
  const url = env("LLM_URL");
  return url ? { kind: "openai", url, apiKey: env("LLM_API_KEY"), model: env("LLM_MODEL") } : null;
}

function draftsFromEnv(): DraftsChoice {
  const want = env("AINBOX_DRAFTS");
  const claude = env("AINBOX_CLAUDE");
  const key = env("ANTHROPIC_API_KEY");
  const anthropic: DraftsChoice | null = key ? { kind: "anthropic", apiKey: key, model: env("AINBOX_FRONTIER_MODEL") } : null;
  if (want === "subscription" || claude === "subscription") return { kind: "claude-cli", bin: env("AINBOX_CLAUDE_CLI"), model: env("AINBOX_CLAUDE_MODEL") };
  if (want === "codex") return { kind: "codex-cli", bin: env("AINBOX_CODEX_CLI"), model: env("AINBOX_CODEX_MODEL") };
  if (want === "mock" || claude === "mock") return { kind: "mock" };
  if (want === "off") return { kind: "off" };
  if (want === "local") return envServer() ?? { kind: "off" };
  if (want === "anthropic") return anthropic ?? { kind: "off" };
  return anthropic ?? envServer() ?? { kind: "off" };
}

function sortingFromEnv(): SortingChoice {
  const want = env("AINBOX_TYPESAFE");
  const key = env("TYPESAFE_API_KEY");
  const typesafe: SortingChoice | null = key ? { kind: "typesafe", apiKey: key, url: env("TYPESAFE_URL"), model: env("AINBOX_TYPESAFE_MODEL") } : null;
  if (want === "off") return { kind: "off" };
  if (want === "mock") return { kind: "mock" };
  if (want === "local") return envServer() ?? { kind: "off" };
  if (want === "live") return typesafe ?? { kind: "off" };
  if (want === "subscription") return { kind: "claude-cli", bin: env("AINBOX_CLAUDE_CLI"), model: env("AINBOX_CLAUDE_MODEL") };
  if (want === "codex") return { kind: "codex-cli", bin: env("AINBOX_CODEX_CLI"), model: env("AINBOX_CODEX_MODEL") };
  return typesafe ?? envServer() ?? { kind: "off" };
}

function embeddingsFromEnv(): EmbeddingsChoice {
  const url = env("EMBEDDINGS_URL");
  return url ? { kind: "tei", url } : { kind: "off" };
}

// ---- saved in the app

const KV = "providers";
const g = globalThis as unknown as { __providers?: Partial<Providers> };

function saved(): Partial<Providers> {
  if (!g.__providers) g.__providers = kvGet<Partial<Providers>>(KV) ?? {};
  return g.__providers;
}

export function providers(): Providers {
  const s = saved();
  return { drafts: s.drafts ?? draftsFromEnv(), sorting: s.sorting ?? sortingFromEnv(), embeddings: s.embeddings ?? embeddingsFromEnv() };
}

export const draftsChoice = () => providers().drafts;
export const sortingChoice = () => providers().sorting;
export const embeddingsChoice = () => providers().embeddings;

/** Changes when the embedding model changes: vectors from two models never mix. */
export function embeddingsIdentity(c: EmbeddingsChoice = embeddingsChoice()): string {
  if (c.kind === "off") return "off";
  return `${c.kind}|${c.url.replace(/\/+$/, "")}|${c.kind === "openai" ? (c.model ?? "") : ""}`;
}

const isUrl = (s: unknown) => typeof s === "string" && /^https?:\/\/[^\s]+$/.test(s.trim());
const text = (v: unknown, max = 300) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

/**
 * Check and tidy a choice sent by the app. A key left out (the app never gets keys back) keeps the
 * saved key of the same kind. Returns the error to show, or the clean choice.
 */
export function cleanChoice(task: Task, raw: unknown, previous: Providers[Task]): { error: string } | { choice: Providers[Task] } {
  const r = (raw ?? {}) as Record<string, unknown>;
  const kind = String(r.kind ?? "");
  if (!KINDS[task].includes(kind)) return { error: `Unknown choice for ${task}: ${kind || "none"}` };
  if (kind === "mock" && process.env.NODE_ENV === "production") return { error: "Test answers are for development only" };
  const prevKey = previous.kind === kind && "apiKey" in previous ? previous.apiKey : undefined;
  const apiKey = text(r.apiKey, 500) ?? prevKey;
  const model = text(r.model, 120);
  const url = text(r.url, 500)?.replace(/\/+$/, "");
  switch (kind) {
    case "off":
    case "mock":
      return { choice: { kind } as Providers[Task] };
    case "anthropic":
    case "typesafe":
      if (!apiKey) return { error: "Paste the API key" };
      if (kind === "typesafe" && r.url !== undefined && r.url !== "" && !isUrl(r.url)) return { error: "The address must start with http:// or https://" };
      return { choice: { kind, apiKey, model, ...(kind === "typesafe" && url ? { url } : {}) } as Providers[Task] };
    case "claude-cli":
    case "codex-cli":
      return { choice: { kind, model, bin: text(r.bin, 500) } as Providers[Task] };
    case "openai":
    case "tei":
      if (!isUrl(r.url)) return { error: "The address must start with http:// or https://" };
      if (task === "embeddings" && kind === "openai" && !model) return { error: "Name the embedding model (for example nomic-embed-text)" };
      return { choice: { kind, url: url!, ...(kind === "openai" ? { apiKey, model } : {}) } as Providers[Task] };
  }
  return { error: `Unknown choice: ${kind}` };
}

/** Save the owner's choice for one task; null puts the task back on the environment's default. */
export function saveChoice(task: Task, choice: Providers[Task] | null) {
  const next = { ...saved() };
  if (choice) (next as Record<Task, unknown>)[task] = choice;
  else delete next[task];
  g.__providers = next;
  kvSet(KV, next);
}

/** For tests. */
export function resetProviders() {
  g.__providers = {};
}

/** What the app may see: never a key, only whether one is set; and where the choice comes from. */
export function providersView() {
  const s = saved();
  const p = providers();
  const hide = (c: Record<string, unknown>) => {
    const { apiKey, ...rest } = c;
    return { ...rest, ...("apiKey" in c || c.kind === "anthropic" || c.kind === "typesafe" ? { apiKeySet: !!apiKey } : {}) };
  };
  return Object.fromEntries(TASKS.map((t) => [t, { ...hide(p[t] as Record<string, unknown>), from: s[t] ? "app" : "environment" }])) as Record<Task, Record<string, unknown> & { kind: string; from: "app" | "environment" }>;
}

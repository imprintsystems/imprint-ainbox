// Any model server with an OpenAI-style /v1/chat/completions (llama.cpp, Ollama, vLLM...), chosen per
// task in the app (settings/providers.ts) or with LLM_URL, LLM_API_KEY, LLM_MODEL. Also LLM_THINKING,
// LLM_TIMEOUT_MS for every server.
import type { OpenAiServer } from "@/settings/providers";

export const llmConfigured = () => !!process.env.LLM_URL;

const envServer = (): OpenAiServer | null => (process.env.LLM_URL ? { url: process.env.LLM_URL, apiKey: process.env.LLM_API_KEY, model: process.env.LLM_MODEL } : null);

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/** base + /v1/<path>, whether or not the address already ends in /v1. */
export function v1(url: string, path: string): string {
  const base = url.replace(/\/+$/, "");
  return base.endsWith("/v1") ? `${base}/${path}` : `${base}/v1/${path}`;
}

/** Some models (Qwen3...) put their reasoning in <think> tags inside the answer. */
export function stripThinking(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
}

export async function llmChat(messages: ChatMessage[], opts: { maxTokens: number; json?: boolean; temperature?: number }, server: OpenAiServer | null = envServer()): Promise<string | null> {
  if (!server) return null;
  const body: Record<string, unknown> = {
    model: server.model || "local",
    messages,
    max_tokens: opts.maxTokens,
    temperature: opts.temperature ?? 0.4,
    ...(opts.json ? { response_format: { type: "json_object" } } : {}),
  };
  // Thinking makes a 27B model ~5x slower and can use the whole token budget before answering (measured
  // 2026-12-10), so it is off unless LLM_THINKING=on. llama.cpp, vLLM and Ollama's OpenAI API accept this field.
  if (process.env.LLM_THINKING !== "on") body.chat_template_kwargs = { enable_thinking: false };
  const key = server.apiKey;
  const res = await fetch(v1(server.url, "chat/completions"), {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(Number(process.env.LLM_TIMEOUT_MS ?? 180_000)),
  }).catch(() => null);
  if (!res?.ok) return null;
  const out = (await res.json().catch(() => null)) as { choices?: { message?: { content?: string } }[] } | null;
  const text = out?.choices?.[0]?.message?.content;
  return text ? stripThinking(text) || null : null;
}

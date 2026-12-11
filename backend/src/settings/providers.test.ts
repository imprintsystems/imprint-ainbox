import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const calls: { url: string; body: Record<string, unknown>; auth?: string }[] = [];
vi.stubGlobal(
  "fetch",
  vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push({ url, body, auth: (init.headers as Record<string, string>).Authorization ?? (init.headers as Record<string, string>)["x-api-key"] });
    if (url.endsWith("/v1/embeddings")) return Response.json({ data: (body.input as string[]).map((_, i) => ({ index: i, embedding: [3, 4] })) });
    if (url.endsWith("/embed")) return Response.json((body.inputs as string[]).map(() => [0.6, 0.8]));
    if (url.includes("anthropic")) return Response.json({ content: [{ type: "text", text: "Hi from Anthropic" }] });
    return Response.json({ choices: [{ message: { content: "Hi from your server" } }] });
  }),
);

const { cleanChoice, providers, providersView, resetProviders, saveChoice, embeddingsIdentity } = await import("./providers");
const { complete, drafter } = await import("@/integrations/claude");
const { typesafeMode } = await import("@/engine/judgments");
const { embed } = await import("@/labels/embed");

const KEYS = ["LLM_URL", "LLM_API_KEY", "LLM_MODEL", "ANTHROPIC_API_KEY", "TYPESAFE_API_KEY", "IMPRINT_DRAFTS", "IMPRINT_TYPESAFE", "IMPRINT_CLAUDE", "EMBEDDINGS_URL"];
const setEnv = (env: Record<string, string>) => {
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, env);
};
afterEach(() => {
  setEnv({});
  resetProviders();
  calls.length = 0;
});

describe("each task's provider", () => {
  it("comes from the environment until the owner picks one in the app", () => {
    setEnv({ ANTHROPIC_API_KEY: "sk-env", LLM_URL: "http://gpu:8080", EMBEDDINGS_URL: "http://tei" });
    expect(providers()).toMatchObject({ drafts: { kind: "anthropic", apiKey: "sk-env" }, sorting: { kind: "openai", url: "http://gpu:8080" }, embeddings: { kind: "tei", url: "http://tei" } });
    saveChoice("drafts", { kind: "openai", url: "http://ollama:11434", model: "qwen3:27b" });
    expect(providers().drafts).toEqual({ kind: "openai", url: "http://ollama:11434", model: "qwen3:27b" });
    expect(drafter()).toBe("local");
    expect(providersView().drafts.from).toBe("app");
    expect(providersView().sorting.from).toBe("environment");
    saveChoice("drafts", null);
    expect(providers().drafts.kind).toBe("anthropic");
  });

  it("is chosen per task: drafts on one server, sorting on another", async () => {
    saveChoice("drafts", { kind: "openai", url: "http://drafts:1", model: "big" });
    saveChoice("sorting", { kind: "openai", url: "http://sort:2/v1", model: "small", apiKey: "k2" });
    expect(await complete("sys", "hello", 50)).toBe("Hi from your server");
    expect(calls[0]).toMatchObject({ url: "http://drafts:1/v1/chat/completions", body: { model: "big" } });
    expect(typesafeMode()).toBe("local");
    const { localAsk } = await import("@/engine/judgments");
    await localAsk({ model: "jev-latest", state: {}, questions: { asks: { type: "noul", instructions: "Asks?" } } }).catch(() => null);
    expect(calls[1]).toMatchObject({ url: "http://sort:2/v1/chat/completions", body: { model: "small" }, auth: "Bearer k2" });
  });

  it("never shows a key to the app, and keeps it when the app sends the choice back without it", () => {
    saveChoice("drafts", { kind: "anthropic", apiKey: "sk-secret", model: "claude-sonnet-4-5" });
    const view = providersView();
    expect(JSON.stringify(view)).not.toContain("sk-secret");
    expect(view.drafts).toMatchObject({ kind: "anthropic", apiKeySet: true });
    const again = cleanChoice("drafts", { kind: "anthropic", model: "claude-opus-4" }, providers().drafts);
    expect(again).toEqual({ choice: { kind: "anthropic", apiKey: "sk-secret", model: "claude-opus-4" } });
    // Another kind never inherits it.
    expect(cleanChoice("sorting", { kind: "typesafe" }, providers().sorting)).toEqual({ error: "Paste the API key" });
  });

  it("refuses unknown kinds, bad addresses and an embedding server without a model", () => {
    const off = { kind: "off" } as const;
    expect(cleanChoice("embeddings", { kind: "anthropic" }, off)).toHaveProperty("error");
    expect(cleanChoice("drafts", { kind: "openai", url: "ollama:11434" }, off)).toEqual({ error: "The address must start with http:// or https://" });
    expect(cleanChoice("embeddings", { kind: "openai", url: "http://ollama:11434" }, off)).toHaveProperty("error");
    expect(cleanChoice("embeddings", { kind: "openai", url: "http://ollama:11434/", model: "nomic-embed-text" }, off)).toEqual({ choice: { kind: "openai", url: "http://ollama:11434", model: "nomic-embed-text", apiKey: undefined } });
  });

  it("tells embedding models apart, so vectors from two models never mix", () => {
    expect(embeddingsIdentity({ kind: "tei", url: "http://tei/" })).toBe(embeddingsIdentity({ kind: "tei", url: "http://tei" }));
    expect(embeddingsIdentity({ kind: "openai", url: "http://o", model: "a" })).not.toBe(embeddingsIdentity({ kind: "openai", url: "http://o", model: "b" }));
  });
});

describe("embeddings", () => {
  it("reads TEI's /embed and OpenAI-style /v1/embeddings, unit length either way", async () => {
    saveChoice("embeddings", { kind: "tei", url: "http://tei" });
    expect(await embed(["a", "b"])).toEqual([[0.6, 0.8], [0.6, 0.8]]);
    saveChoice("embeddings", { kind: "openai", url: "http://ollama:11434", model: "nomic-embed-text" });
    expect(await embed(["a"])).toEqual([[0.6, 0.8]]);
    expect(calls.at(-1)).toMatchObject({ url: "http://ollama:11434/v1/embeddings", body: { model: "nomic-embed-text", input: ["a"] } });
  });
});

describe("drafts through a CLI logged in on this machine", () => {
  const dir = mkdtempSync(join(tmpdir(), "ainbox-cli-"));
  const fake = (name: string, script: string) => {
    const p = join(dir, name);
    writeFileSync(p, `#!/bin/sh\n${script}\n`);
    chmodSync(p, 0o755);
    return p;
  };

  it("Claude Code: the subscription, never an API key", async () => {
    const bin = fake("claude", `echo "$@" > ${dir}/claude-args; env | grep -c ANTHROPIC_API_KEY > ${dir}/claude-key; cat > /dev/null; echo '{"result":"Hi from Claude Code"}'`);
    process.env.ANTHROPIC_API_KEY = "sk-should-not-pass";
    saveChoice("drafts", { kind: "claude-cli", bin, model: "opus" });
    expect(drafter()).toBe("subscription");
    expect(await complete("Be brief.", "hello", 50)).toBe("Hi from Claude Code");
    expect(readFileSync(`${dir}/claude-args`, "utf8")).toContain("--model opus");
    expect(readFileSync(`${dir}/claude-key`, "utf8").trim()).toBe("0");
  });

  it("Codex: instructions and message on stdin, the last message is the answer", async () => {
    const bin = fake("codex", `echo "$@" > ${dir}/codex-args; cat > ${dir}/codex-in; while [ $# -gt 0 ]; do if [ "$1" = "--output-last-message" ]; then echo "Hi from Codex" > "$2"; fi; shift; done`);
    saveChoice("drafts", { kind: "codex-cli", bin, model: "gpt-5-codex" });
    expect(drafter()).toBe("codex");
    expect(await complete("Be brief.", "hello", 50)).toBe("Hi from Codex");
    expect(readFileSync(`${dir}/codex-args`, "utf8")).toMatch(/^exec --skip-git-repo-check --sandbox read-only .*--model gpt-5-codex -$/m);
    expect(readFileSync(`${dir}/codex-in`, "utf8")).toBe("Be brief.\n\n---\n\nhello");
  });

  it("a CLI that fails gives no draft instead of an error", async () => {
    saveChoice("drafts", { kind: "codex-cli", bin: fake("broken", "exit 3") });
    expect(await complete("s", "u", 10)).toBeNull();
  });
});

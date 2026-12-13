// Your own model server: its models listed (/v1/models), and Ollama or LM Studio found next to the inbox.
import { describe, expect, it, vi } from "vitest";

const asked: { url: string; auth?: string }[] = [];
vi.stubGlobal(
  "fetch",
  vi.fn(async (url: string, init?: RequestInit) => {
    asked.push({ url, auth: (init?.headers as Record<string, string> | undefined)?.Authorization });
    if (url.startsWith("http://127.0.0.1:11434/")) return new Response(JSON.stringify({ object: "list", data: [{ id: "qwen3:8b" }, { id: "llama3.2" }] }));
    if (url.startsWith("https://llm.example.org/")) return init?.headers && "Authorization" in init.headers ? new Response(JSON.stringify({ data: [{ id: "big" }] })) : new Response("no", { status: 401 });
    throw new TypeError("fetch failed");
  }),
);

const { listModels, nearbyServers } = await import("./llm");

describe("model servers", () => {
  it("lists a server's models, with its key when it needs one", async () => {
    expect(await listModels({ url: "https://llm.example.org/v1" })).toBeNull();
    expect(await listModels({ url: "https://llm.example.org/v1", apiKey: "k" })).toEqual(["big"]);
    expect(asked.at(-1)).toEqual({ url: "https://llm.example.org/v1/models", auth: "Bearer k" });
    expect(await listModels({ url: "http://10.0.0.9:8080" })).toBeNull();
  });

  it("finds Ollama running next to the inbox; LM Studio isn't there", async () => {
    expect(await nearbyServers()).toEqual([{ name: "Ollama", url: "http://127.0.0.1:11434", models: ["qwen3:8b", "llama3.2"] }]);
  });
});

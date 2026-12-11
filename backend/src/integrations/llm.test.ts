import { afterEach, describe, expect, it, vi } from "vitest";

const calls: { url: string; body: Record<string, unknown>; auth?: string }[] = [];
let reply = "Sure, Tuesday works.";
vi.stubGlobal(
  "fetch",
  vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)), auth: (init.headers as Record<string, string>).Authorization });
    return new Response(JSON.stringify({ choices: [{ message: { content: reply } }] }), { status: 200 });
  }),
);

const { complete, drafter } = await import("./claude");
const { localAsk, localPrompt, readLocal, typesafeMode } = await import("@/engine/judgments");
const { stripThinking } = await import("./llm");

const KEYS = ["LLM_URL", "LLM_API_KEY", "LLM_MODEL", "LLM_THINKING", "ANTHROPIC_API_KEY", "TYPESAFE_API_KEY", "IMPRINT_DRAFTS", "IMPRINT_TYPESAFE", "IMPRINT_CLAUDE"];
const set = (env: Record<string, string>) => {
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, env);
};
afterEach(() => {
  set({});
  calls.length = 0;
});

describe("the switches", () => {
  it("drafts: your server unless told otherwise or Anthropic's key is set", () => {
    set({ LLM_URL: "http://10.0.0.1:8080" });
    expect(drafter()).toBe("local");
    set({ LLM_URL: "http://10.0.0.1:8080", ANTHROPIC_API_KEY: "sk" });
    expect(drafter()).toBe("api");
    set({ LLM_URL: "http://10.0.0.1:8080", ANTHROPIC_API_KEY: "sk", IMPRINT_DRAFTS: "local" });
    expect(drafter()).toBe("local");
    set({ LLM_URL: "http://10.0.0.1:8080", IMPRINT_DRAFTS: "anthropic" });
    expect(drafter()).toBe("off");
    set({ IMPRINT_DRAFTS: "local" });
    expect(drafter()).toBe("off");
    set({});
    expect(drafter()).toBe("off");
  });

  it("sorting: same rules with TypeSafe", () => {
    set({ LLM_URL: "http://10.0.0.1:8080" });
    expect(typesafeMode()).toBe("local");
    set({ LLM_URL: "http://10.0.0.1:8080", TYPESAFE_API_KEY: "ts" });
    expect(typesafeMode()).toBe("live");
    set({ LLM_URL: "http://10.0.0.1:8080", TYPESAFE_API_KEY: "ts", IMPRINT_TYPESAFE: "local" });
    expect(typesafeMode()).toBe("local");
    set({ IMPRINT_TYPESAFE: "mock" });
    expect(typesafeMode()).toBe("mock");
  });
});

describe("drafts on your own server", () => {
  it("calls the OpenAI-style endpoint with the key, the model, thinking off", async () => {
    set({ LLM_URL: "http://10.0.0.1:8080/", LLM_API_KEY: "k1", LLM_MODEL: "qwen" });
    expect(await complete("Write like Dana.", "Chat...", 300)).toBe("Sure, Tuesday works.");
    expect(calls[0].url).toBe("http://10.0.0.1:8080/v1/chat/completions");
    expect(calls[0].auth).toBe("Bearer k1");
    expect(calls[0].body).toMatchObject({ model: "qwen", max_tokens: 300, chat_template_kwargs: { enable_thinking: false }, messages: [{ role: "system", content: "Write like Dana." }, { role: "user", content: "Chat..." }] });
  });

  it("LLM_THINKING=on leaves thinking to the model; its <think> part is never in the draft", async () => {
    set({ LLM_URL: "http://10.0.0.1:8080/v1", LLM_THINKING: "on" });
    reply = "<think>They want a time.</think>\nTuesday at 10?";
    expect(await complete("s", "u", 100)).toBe("Tuesday at 10?");
    expect(calls[0].url).toBe("http://10.0.0.1:8080/v1/chat/completions");
    expect(calls[0].body.chat_template_kwargs).toBeUndefined();
    reply = "Sure, Tuesday works.";
  });

  it("strips thinking", () => {
    expect(stripThinking("<think>a\nb</think> Hi")).toBe("Hi");
  });
});

describe("sorting on your own server", () => {
  const body = {
    model: "jev",
    state: { owner: { name: "Dana" }, messages: [{ from: "Maya", text: "Can you send pricing by Friday?" }] },
    questions: {
      asks: { type: "noul" as const, instructions: "Does Maya ask Dana something?", criteria: { true: "a question", false: "news" } },
      urgency: { type: "score" as const, instructions: "By when?", criteria: ["can wait", "this week", "today"] },
      kind: { type: "choice" as const, instructions: "What is it?", criteria: { customer: "a customer", investor: "an investor" } },
    },
  };

  it("asks every question in one prompt", () => {
    const p = localPrompt(body);
    expect(p.system).toContain('"asks": a number from 0 to 1');
    expect(p.system).toContain("0 = can wait; 1 = this week; 2 = today");
    expect(p.system).toContain('one of "customer", "investor"');
    expect(JSON.parse(p.user).messages[0].text).toContain("pricing");
  });

  it("reads the answers back in TypeSafe's shapes, ignoring what does not fit", () => {
    expect(readLocal(body, 'Here: {"asks": 0.95, "urgency": 1, "kind": "customer"} done')).toEqual({
      asks: { type: "noul", noul: 0.95 },
      urgency: { type: "score", score: 1, probabilities: {} },
      kind: { type: "choice", choice: "customer", probabilities: { customer: 0.8 } },
    });
    expect(readLocal(body, '{"asks": true, "urgency": "soon", "kind": "alien"}')).toEqual({ asks: { type: "noul", noul: 1 } });
  });

  it("asks your server in JSON mode", async () => {
    set({ LLM_URL: "http://10.0.0.1:8080" });
    reply = '{"asks": 0.9, "urgency": 2, "kind": "investor"}';
    expect(await localAsk(body)).toMatchObject({ asks: { noul: 0.9 }, kind: { choice: "investor" } });
    expect(calls[0].body).toMatchObject({ response_format: { type: "json_object" }, temperature: 0 });
    reply = "Sure, Tuesday works.";
  });
});

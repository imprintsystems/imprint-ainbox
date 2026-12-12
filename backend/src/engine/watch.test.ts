// "Not watched": no AI works on the conversation. Every model call is counted here; none may happen for
// a not-watched person, except the Draft the owner presses.
import { beforeEach, describe, expect, it, vi } from "vitest";

const modelCalls: string[] = [];
vi.mock("@/integrations/claude", () => ({
  complete: vi.fn(async (system: string) => {
    modelCalls.push(system.slice(0, 40));
    return system.includes('{"message"') ? JSON.stringify({ message: "Sure, Friday works.", rules_used: [], facts_used: [] }) : JSON.stringify({ points: ["x"], you: [], them: [] });
  }),
  drafter: () => "api",
}));
vi.mock("@/integrations/imprint", () => ({ daemonKnown: () => true, daemonUrl: async () => null, writingContext: async () => null, recall: async () => [], addRule: async () => false }));
process.env.IMPRINT_AUTO_DRAFTS = "true";

const { liveStore, replaceStore } = await import("@/db/store");
const { ingest } = await import("./stitcher");
const { judge } = await import("./judgments");
const { draftImportant } = await import("@/integrations/pipeline");
const { assist } = await import("./assist");
const { learnFromSentDraft } = await import("./drafting");
const { notWatched, setWatched } = await import("./watch");
const { buildMcp } = await import("@/mcp/server");
const { filterChats } = await import("./filters");
const { snapshot } = await import("./view");
const { POST } = await import("@/routes/people/[id]/[action]/route");

let store: ReturnType<typeof liveStore>;
const say = (name: string, phone: string, id: string, text: string) => ingest(store, { channel: "whatsapp", direction: "inbound", externalId: id, occurredAt: Date.now() - 60_000, text, from: { name, phone } });

beforeEach(() => {
  store = { ...liveStore(), chatRoutes: {} };
  replaceStore(store);
  modelCalls.length = 0;
  say("Mia Keller", "+41790000001", "w1", "Can you send me the contract by Friday?");
  say("Tom Weber", "+41790000002", "w2", "Can we meet next week to talk about the pilot?");
});
const person = (name: string) => store.people.find((p) => p.displayName === name)!;
const loopOf = (name: string) => store.loops.find((l) => l.personId === person(name).id)!;

describe("not watched", () => {
  it("the owner's choice wins; without one, a mute in the app decides", () => {
    const mia = person("Mia Keller");
    expect(notWatched(mia)).toBe(false);
    mia.mutedRemote = true;
    expect(notWatched(mia)).toBe(true);
    setWatched(store, mia, true);
    expect(notWatched(mia)).toBe(false);
    setWatched(store, mia, false);
    mia.mutedRemote = false;
    expect(notWatched(mia)).toBe(true);
  });

  it("sorting: no model is asked, patterns only", async () => {
    setWatched(store, person("Mia Keller"), false);
    const ask = vi.fn(async () => ({}));
    expect(await judge(store, person("Mia Keller"), ask)).toBeNull();
    expect(ask).not.toHaveBeenCalled();
  });

  it("the background: no fact lookup and no automatic draft for it, the others as before", async () => {
    setWatched(store, person("Mia Keller"), false);
    const look = vi.fn(async () => []);
    await draftImportant(store, [{ loop: loopOf("Mia Keller"), person: person("Mia Keller") }, { loop: loopOf("Tom Weber"), person: person("Tom Weber") }], look, () => true, null);
    expect(look.mock.calls.map((c) => (c as unknown[])[0])).toEqual(["Tom Weber"]);
    expect(store.artifacts.some((a) => a.loopId === loopOf("Mia Keller").id)).toBe(false);
  });

  it("catch-up and loose ends come from patterns, no model", async () => {
    setWatched(store, person("Mia Keller"), false);
    const up = await assist(store, person("Mia Keller"), "catchup");
    const ends = await assist(store, person("Mia Keller"), "loose_ends");
    expect(up).toMatchObject({ action: "catchup", by: "rules" });
    expect(ends).toMatchObject({ action: "loose_ends", by: "rules" });
    expect(modelCalls).toEqual([]);
  });

  it("the owner's own Draft press still writes a draft", async () => {
    setWatched(store, person("Mia Keller"), false);
    const d = await assist(store, person("Mia Keller"), "draft");
    expect(d).toMatchObject({ action: "draft", text: "Sure, Friday works." });
    expect(modelCalls).toHaveLength(1);
  });

  it("no rule is learned from what the owner changed", async () => {
    setWatched(store, person("Mia Keller"), false);
    const extract = vi.fn(async () => null);
    expect(await learnFromSentDraft(store, person("Mia Keller"), "Hi Mia, Friday works for me.", "Hi Mia, Friday works.", "whatsapp", extract)).toBeNull();
    expect(extract).not.toHaveBeenCalled();
  });

  it("hand off is refused (no AI), watch and unwatch from the route, and the list shows it", async () => {
    const id = person("Mia Keller").id;
    const call = (action: string, body = {}) => POST(new Request(`http://x/api/people/${id}/${action}`, { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ id, action }) });
    await call("unwatch");
    expect(person("Mia Keller").watch).toBe("off");
    const r = await call("handoff", { instruction: "tell her yes" });
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error: string }).error).toMatch(/not watched/);
    const chats = snapshot(store).chats;
    expect(chats.find((c) => c.person.id === id)?.meta).toMatchObject({ notWatched: true, watch: "off" });
    expect(filterChats(chats, { notWatched: true }).map((c) => c.person.displayName)).toEqual(["Mia Keller"]);
    await call("watch");
    expect(person("Mia Keller").watch).toBe("on");
  });

  it("Claude Code / Codex (/mcp) don't see it at all", async () => {
    setWatched(store, person("Mia Keller"), false);
    const mcp = buildMcp(store) as unknown as { _registeredTools: Record<string, { handler: (a: unknown) => Promise<{ content: { text: string }[] }> }> };
    const run = async (name: string, args: unknown = {}) => mcp._registeredTools[name].handler(args).then((r) => r.content[0].text);
    expect(await run("search_chats", { query: "Mia" })).not.toContain("Mia Keller");
    expect(await run("search_chats", { query: "contract" })).not.toContain("Mia Keller");
    await expect(run("read_conversation", { personId: person("Mia Keller").id })).rejects.toThrow(/No person/);
    expect(await run("search_chats", { query: "Tom" })).toContain("Tom Weber");
  });
});

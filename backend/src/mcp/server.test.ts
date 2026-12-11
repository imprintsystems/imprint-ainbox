import { afterAll, beforeAll, describe, expect, it } from "vitest";

process.env.DRY_RUN = "true";
process.env.IMPRINT_TYPESAFE = "off";
const { buildApp } = await import("@/server");
const { liveStore, replaceStore } = await import("@/db/store");
const { ingest } = await import("@/engine/stitcher");

const { DatabaseSync } = await import("node:sqlite");
const { OwnerAuth } = await import("@/auth/owner");

// The owner's own tool, with an access key made the way the Account screen makes one.
const auth = new OwnerAuth(new DatabaseSync(":memory:"));
const made = auth.createKey("Claude Code");
if ("error" in made) throw new Error(made.error);
const app = buildApp({ auth });
const H = { authorization: `Bearer ${made.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" };
let n = 0;
async function rpc(method: string, params: Record<string, unknown> = {}) {
  const r = await app.inject({ method: "POST", url: "/mcp", headers: H, payload: JSON.stringify({ jsonrpc: "2.0", id: ++n, method, params }) });
  expect(r.statusCode).toBe(200);
  const body = r.json();
  if (body.error) throw new Error(JSON.stringify(body.error));
  return body.result;
}
const call = async (name: string, args: Record<string, unknown> = {}) => JSON.parse((await rpc("tools/call", { name, arguments: args })).content[0].text);

beforeAll(() => {
  const store = liveStore();
  store.chatRoutes = {};
  store.owner.name = "Erik";
  replaceStore(store);
  const at = Date.now() - 3600_000;
  ingest(store, { channel: "whatsapp", direction: "inbound", externalId: "m1", occurredAt: at, text: "Can you send me the pricing for the pilot by Friday?", from: { name: "Jonas Weber", phone: "+41790000001" } });
  ingest(store, { channel: "gmail", direction: "inbound", externalId: "g1", occurredAt: at + 1000, text: "Thanks for the call, here are my notes.", subject: "Notes", from: { name: "Maya Brandt", email: "maya@northwind.vc" } });
});
afterAll(() => app.close());

describe("MCP for the owner's agents", () => {
  it("initializes and offers read and draft tools only", async () => {
    const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    expect(init.serverInfo.name).toBe("imprint-inbox");
    const tools = (await rpc("tools/list")).tools.map((t: { name: string }) => t.name).sort();
    expect(tools).toEqual(["draft_reply", "needs_you", "open_promises", "read_conversation", "search_chats"]);
    expect(tools.join(" ")).not.toMatch(/send|approve|archive|delete/);
  });

  it("finds people and reads their conversation", async () => {
    const hits = await call("search_chats", { query: "pricing" });
    expect(hits.map((h: { name: string }) => h.name)).toEqual(["Jonas Weber"]);
    const conv = await call("read_conversation", { personId: hits[0].personId });
    expect(conv.person.name).toBe("Jonas Weber");
    expect(conv.messages[0]).toMatchObject({ from: "Jonas Weber", channel: "whatsapp", text: expect.stringContaining("pricing") });
  });

  it("lists what needs the owner, not the rest", async () => {
    expect((await call("needs_you")).map((o: { name: string }) => o.name)).not.toContain("Jonas Weber");
    const { db } = await import("@/db/store");
    db().people.find((p) => p.displayName === "Jonas Weber")!.importance = "important";
    const open = await call("needs_you");
    expect(open.map((o: { name: string }) => o.name)).toContain("Jonas Weber");
  });

  it("prepares a draft that waits in Imprint and sends nothing", async () => {
    const [jonas] = await call("search_chats", { query: "Jonas" });
    const r = await call("draft_reply", { personId: jonas.personId, instruction: "say the pricing comes Thursday" });
    expect(r.status).toMatch(/owner sends it/);
    expect(r.draft.body.length).toBeGreaterThan(5);
    const { db } = await import("@/db/store");
    expect(db().outbox).toEqual([]);
  });

  it("refuses unknown people with a helpful message, and needs an access key", async () => {
    const r = await rpc("tools/call", { name: "read_conversation", arguments: { personId: "nope" } });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/search_chats/);
    expect((await app.inject({ method: "POST", url: "/mcp", headers: { ...H, authorization: "Bearer imp_wrong" }, payload: "{}" })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/mcp", headers: { ...H, authorization: "" }, payload: "{}" })).statusCode).toBe(401);
    // Not through the browser's API either without signing in.
    expect((await app.inject({ method: "POST", url: "/api/mcp", headers: H, payload: "{}" })).statusCode).toBe(401);
  });
});

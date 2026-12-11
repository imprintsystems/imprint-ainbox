import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/claude", () => ({ complete: vi.fn(async () => null) }));
vi.mock("@/integrations/imprint", () => ({
  daemonKnown: () => false,
  daemonUrl: async () => null,
  writingContext: async () => null,
  recall: async () => [],
  addRule: async () => false,
}));

const { emptyStore } = await import("@/db/store");
const { ingest } = await import("@/engine/stitcher");
const { assertSlackRequest } = await import("@/db/guards");
const { pullSlack, sendSlack, signalsFromDm, slackText, slackAuthUrl } = await import("./slack");
const { importanceOf } = await import("@/engine/importance");
const { idOn } = await import("@/engine/executor");
const { linkedPeople } = await import("@/engine/links");
type Store = import("@/engine/types").Store;

let store: Store;
const now = Math.floor(Date.now() / 1000);
const users = {
  U1: { id: "U1", name: "Lea", real_name: "Lea Meier", profile: { real_name: "Lea Meier", email: "lea@fund.vc" } },
  U2: { id: "U2", name: "tom", profile: { real_name: "Tom Weber", email: "Tom@Acme.io" } },
  U3: { id: "U3", name: "bot", is_bot: true, profile: { real_name: "Standup Bot" } },
  U4: { id: "U4", name: "ana", profile: { real_name: "Ana Costa", email: "ana@acme.io" } },
};

function fakeSlack(calls: string[]) {
  return async <T,>(method: string, params: Record<string, string>): Promise<T> => {
    calls.push(method);
    const out: Record<string, unknown> = {
      "conversations.list":
        params.types === "mpim"
          ? { channels: [{ id: "G7", name: "mpdm-lea--tom--ana-1", updated: 3 }] }
          : { channels: [{ id: "D2", user: "U2", updated: 2 }, { id: "D3", user: "U3", updated: 1 }] },
      "conversations.members": { members: ["U1", "U2", "U4"] },
      "users.info": { user: users[params.user as keyof typeof users] },
      "search.messages": { messages: { matches: [{ ts: `${now - 600}.000100`, user: "U4", text: "<@U1> can you check the pricing page before Friday?", channel: { id: "C9", name: "launch" } }] } },
    };
    if (method === "conversations.history")
      return (params.channel === "D2"
        ? { messages: [{ ts: `${now - 3600}.000200`, user: "U2", text: "Can you send me the deck &amp; the <https://acme.io/model|model>? cc <@U4>" }, { ts: `${now - 7200}.000100`, user: "U1", text: "Great call today" }, { ts: `${now - 100}.0001`, subtype: "channel_join", user: "U2", text: "joined" }] }
        : params.channel === "G7"
          ? { messages: [{ ts: `${now - 30}.0003`, user: "U4", text: "<@U1> are you in for the offsite?" }, { ts: `${now - 900}.0002`, user: "U2", text: "Offsite in March?" }] }
          : { messages: [{ ts: `${now - 50}.0001`, user: "U3", text: "Daily standup" }] }) as T;
    return out[method] as T;
  };
}

beforeEach(() => {
  store = emptyStore();
  store.chatRoutes = {};
  store.owner.name = "Lea Meier";
  (globalThis as { __slackUsers?: unknown }).__slackUsers = undefined;
});

describe("Slack", () => {
  it("turns Slack markup into plain text with names", () => {
    const m = new Map([["U4", { id: "U4", name: "Ana Costa", bot: false }]]);
    expect(slackText("Hi <@U4>, see <#C1|launch> and <https://a.io|the doc> &amp; <!here>", m)).toBe("Hi @Ana Costa, see #launch and the doc & @here");
  });

  it("reads a DM as signals from the other person, skipping joins and bots", () => {
    const sig = signalsFromDm("U1", { id: "U2", name: "Tom Weber", email: "tom@acme.io", bot: false }, [
      { ts: "1700000000.0001", user: "U2", text: "Hi" },
      { ts: "1700000100.0001", user: "U1", text: "Hey" },
      { ts: "1700000200.0001", user: "U2", subtype: "channel_join", text: "joined" },
      { ts: "1700000300.0001", user: "U2", bot_id: "B1", text: "bot says" },
    ], new Map(), "D2");
    expect(sig.map((s) => [s.direction, s.text])).toEqual([["inbound", "Hi"], ["outbound", "Hey"]]);
    expect(sig[0]).toMatchObject({ channel: "slack", externalId: "slack-D2-1700000000.0001", from: { slack: "U2", email: "tom@acme.io" } });
  });

  it("pulls DMs and mentions into people and opens a loop for the question; bots are skipped", async () => {
    const calls: string[] = [];
    await pullSlack(store, fakeSlack(calls), "U1");
    const tom = store.people.find((p) => p.displayName === "Tom Weber")!;
    const ana = store.people.find((p) => p.displayName === "Ana Costa")!;
    expect(store.people.find((p) => p.displayName === "Standup Bot")).toBeUndefined();
    expect(tom.scope).toBe("work");
    expect(tom.identifiers.slack).toEqual(["U2"]);
    expect(store.chatRoutes!["slack:U2"]).toBe("D2");
    expect(store.signals.filter((s) => s.personId === tom.id).map((s) => s.rawText)).toEqual(["Great call today", "Can you send me the deck & the model? cc @Ana Costa"]);
    expect(store.signals.find((s) => s.personId === ana.id)?.rawText).toBe("In #launch: @Lea Meier can you check the pricing page before Friday?");
    expect(store.loops.some((l) => l.personId === tom.id && l.state === "ready")).toBe(true);
    expect(calls).not.toContain("chat.postMessage");
  });

  it("skips a conversation Slack refuses to read instead of failing the whole sync", async () => {
    const base = fakeSlack([]);
    const refusing = (async (method: string, params: Record<string, string>) => {
      if (method === "conversations.history" && params.channel === "D3") throw new Error("Slack conversations.history: channel_not_found");
      return base(method, params);
    }) as typeof base;
    await pullSlack(store, refusing, "U1");
    expect(store.people.map((p) => p.displayName)).toContain("Tom Weber");
    const broken = (async (method: string, params: Record<string, string>) => {
      if (method === "conversations.history") throw new Error("Slack conversations.history: ratelimited");
      return base(method, params);
    }) as typeof base;
    await expect(pullSlack(store, broken, "U1")).rejects.toThrow(/ratelimited/);
  });

  it("keeps a Slack contact's DM apart from their Gmail, linked by email", async () => {
    ingest(store, { channel: "gmail", direction: "inbound", externalId: "g1", occurredAt: Date.now() - 86_400_000, text: "Contract attached", subject: "Contract", from: { name: "Tom Weber", email: "tom@acme.io" } });
    await pullSlack(store, fakeSlack([]), "U1");
    const toms = store.people.filter((p) => p.displayName === "Tom Weber");
    expect(toms.map((p) => p.app).sort()).toEqual(["gmail", "slack"]);
    const [gmail, slack] = [toms.find((p) => p.app === "gmail")!, toms.find((p) => p.app === "slack")!];
    expect(store.signals.filter((s) => s.personId === gmail.id).every((s) => s.channel === "gmail")).toBe(true);
    expect(store.signals.filter((s) => s.personId === slack.id).every((s) => s.channel === "slack")).toBe(true);
    expect(linkedPeople(store, gmail).map((p) => p.id)).toEqual([slack.id]);
  });

  it("only reads, and sends only when DRY_RUN is off", async () => {
    expect(() => assertSlackRequest(store, "conversations.history")).not.toThrow();
    expect(() => assertSlackRequest(store, "chat.delete")).toThrow(/approval/);
    expect(() => assertSlackRequest(store, "chat.postMessage")).toThrow();
    expect(store.debug[0].text).toMatch(/chat.postMessage blocked while DRY_RUN is on/);
    await sendSlack(store, "U2", "Sending it now");
    expect(store.outbox[0]).toMatchObject({ channel: "slack", to: "U2", dryRun: true });
  });

  it("signs in with PKCE and user scopes only, no client secret", () => {
    process.env.SLACK_CLIENT_ID = "123.456";
    const url = new URL(slackAuthUrl("http://localhost:3100/api/slack/callback"));
    expect(url.origin + url.pathname).toBe("https://slack.com/oauth/v2/authorize");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("user_scope")).toContain("im:history");
    expect(url.searchParams.get("scope")).toBeNull();
    expect(url.searchParams.has("client_secret")).toBe(false);
    delete process.env.SLACK_CLIENT_ID;
  });

  it("a group DM is one row named after its people, with authors; a mention of the owner makes it need them; replies go to that group", async () => {
    await pullSlack(store, fakeSlack([]), "U1");
    const group = store.people.find((p) => p.group)!;
    expect(group.displayName).toBe("Tom, Ana");
    expect(group.scope).toBe("work");
    const sigs = store.signals.filter((s) => s.personId === group.id);
    expect(sigs.map((s) => [s.author, !!s.toYou])).toEqual([["Tom Weber", false], ["Ana Costa", true]]);
    expect(importanceOf(store, group)).toMatchObject({ important: true, reason: "Ana Costa wrote to you" });
    expect(store.people.filter((p) => !p.group).map((p) => p.displayName).sort()).toEqual(["Ana Costa", "Tom Weber"]);
    expect(idOn(group, "slack")).toBe("slack-group-G7");
    expect(store.chatRoutes?.["slack-group-G7"]).toBe("G7");
  });

  it("disconnect revokes at Slack, and the guard allows nothing else new", () => {
    expect(() => assertSlackRequest(store, "auth.revoke")).not.toThrow();
    expect(() => assertSlackRequest(store, "conversations.members")).not.toThrow();
    expect(() => assertSlackRequest(store, "chat.delete")).toThrow();
    expect(() => assertSlackRequest(store, "conversations.invite")).toThrow();
  });
});

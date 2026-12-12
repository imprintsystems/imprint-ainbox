// Slack in the desktop app: Imprint's Slack app, the sign-in in the owner's browser, back through the
// relay to this computer. The callback comes without the window's cookie: accepted only for a sign-in
// started here, once.
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";

const dir = mkdtempSync(join(tmpdir(), "imprint-slack-desktop-"));
process.env.DATA_DIR = dir;
process.env.SLACK_CLIENT_ID = "11350477838870.12849981227107";
process.env.SLACK_REDIRECT_URI = "https://relay.imprintsystems.ai/slack/callback";

// A fake Slack: oauth.v2.access hands out a user token when the PKCE verifier matches the challenge.
const fake = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const p = new URLSearchParams(body);
    res.setHeader("content-type", "application/json");
    if (req.url === "/api/oauth.v2.access" && p.get("code") === "good-code" && p.get("code_verifier") && p.get("redirect_uri") === process.env.SLACK_REDIRECT_URI)
      return res.end(JSON.stringify({ ok: true, team: { id: "T1", name: "Acme Team" }, authed_user: { id: "U1", access_token: "xoxp-1" } }));
    res.end(JSON.stringify({ ok: false, error: "invalid_code" }));
  });
});
await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
process.env.IMPRINT_SLACK_MOCK = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;

const { OwnerAuth } = await import("@/auth/owner");
const { buildApp } = await import("@/server");
const app = buildApp({ auth: new OwnerAuth(new DatabaseSync(":memory:")), localApp: { token: "launch", port: 18777 } });
const H = { host: "127.0.0.1:18777" };
const window = { ...H, cookie: "ainbox_session=launch" };

afterAll(async () => {
  await app.close();
  fake.close();
  rmSync(dir, { recursive: true, force: true });
});

async function start(): Promise<{ url: URL; state: string }> {
  const r = await app.inject({ method: "GET", url: "/api/slack/connect?json=1", headers: window });
  const url = new URL((r.json() as { url: string }).url);
  return { url, state: url.searchParams.get("state")! };
}

describe("Slack in the desktop app", () => {
  it("the screens know it goes through Imprint's app and the browser", async () => {
    const s = (await app.inject({ method: "GET", url: "/api/state", headers: window })).json() as { slack: { configured: boolean; viaRelay: boolean } };
    expect(s.slack).toMatchObject({ configured: true, viaRelay: true });
  });

  it("the sign-in address: Imprint's client id, back through the relay, with this computer's port in it", async () => {
    const { url, state } = await start();
    expect(url.searchParams.get("client_id")).toBe("11350477838870.12849981227107");
    expect(url.searchParams.get("redirect_uri")).toBe("https://relay.imprintsystems.ai/slack/callback");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(state).toMatch(/^l18777-[A-Za-z0-9_-]{16,}$/);
  });

  it("the callback without the window's cookie: refused for a sign-in not started here", async () => {
    const r = await app.inject({ method: "GET", url: "/api/slack/callback?code=good-code&state=l18777-NotStartedHereAtAll123", headers: H });
    expect(r.statusCode).toBe(401);
  });

  it("accepted for one started here: connected, the browser says so; the same callback again is refused", async () => {
    const { state } = await start();
    const cb = `/api/slack/callback?code=good-code&state=${encodeURIComponent(state)}`;
    const r = await app.inject({ method: "GET", url: cb, headers: H });
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toMatch(/text\/html/);
    expect(r.body).toContain("Acme Team is connected");
    expect((await app.inject({ method: "GET", url: cb, headers: H })).statusCode).toBe(401);
  });

  it("a cancelled sign-in says so in the browser", async () => {
    const { state } = await start();
    const r = await app.inject({ method: "GET", url: `/api/slack/callback?error=access_denied&state=${encodeURIComponent(state)}`, headers: H });
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain("cancelled");
  });

  it("still only on this machine's address", async () => {
    const { state } = await start();
    expect((await app.inject({ method: "GET", url: `/api/slack/callback?code=good-code&state=${encodeURIComponent(state)}`, headers: { host: "evil.example:18777" } })).statusCode).toBe(403);
  });
});

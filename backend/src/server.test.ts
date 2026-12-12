import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { OwnerAuth } from "@/auth/owner";
import { buildApp } from "./server";

const web = mkdtempSync(join(tmpdir(), "ainbox-web-"));
writeFileSync(join(web, "index.html"), "<!doctype html><title>Imprint</title>");
writeFileSync(join(web, "app.js"), "console.log(1)");

const auth = new OwnerAuth(new DatabaseSync(":memory:"));
const app = buildApp({ auth, webDist: web });
afterAll(() => app.close());

const cookieFrom = (setCookie: string | string[] | undefined) => String(Array.isArray(setCookie) ? setCookie[0] : setCookie).split(";")[0];
const login = (body: Record<string, string>, headers: Record<string, string> = {}) => app.inject({ method: "POST", url: "/auth/login", headers: { "content-type": "application/json", ...headers }, payload: body });
const NEW = { login: "ana", password: "a long passphrase" };

describe("the front door", () => {
  it("answers health and serves the web app without signing in", async () => {
    expect((await app.inject({ method: "GET", url: "/health" })).json()).toMatchObject({ ok: true });
    expect((await app.inject({ method: "GET", url: "/" })).body).toContain("<title>Imprint</title>");
    expect((await app.inject({ method: "GET", url: "/app.js" })).body).toBe("console.log(1)");
    expect((await app.inject({ method: "GET", url: "/people/123" })).body).toContain("<title>Imprint</title>");
  });

  it("keeps the API, keys and /me closed without a session", async () => {
    expect((await app.inject({ method: "GET", url: "/api/state" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/me" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/me/keys" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/nope" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/state", headers: { cookie: "ainbox_session=made-up" } })).statusCode).toBe(401);
  });

  it("refuses a wrong login or password", async () => {
    expect((await login({ login: "admin", password: "nope" })).statusCode).toBe(401);
    expect((await login({ login: "root", password: "admin" })).statusCode).toBe(401);
  });

  it("signs in with admin/admin, then allows nothing but changing them", async () => {
    const r = await login({ login: "admin", password: "admin" });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ login: "admin", mustChange: true });
    expect(String(r.headers["set-cookie"])).toMatch(/HttpOnly; SameSite=Lax/);
    expect(String(r.headers["set-cookie"])).not.toMatch(/Secure/);
    const cookie = cookieFrom(r.headers["set-cookie"]);
    expect((await app.inject({ method: "GET", url: "/me", headers: { cookie } })).json()).toEqual({ login: "admin", mustChange: true });
    const blocked = await app.inject({ method: "GET", url: "/api/state", headers: { cookie } });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().mustChange).toBe(true);
    expect((await app.inject({ method: "POST", url: "/me/keys", headers: { cookie } })).statusCode).toBe(403);

    const weak = await app.inject({ method: "POST", url: "/auth/password", headers: { cookie }, payload: { current: "admin", login: "ana", password: "admin" } });
    expect(weak.statusCode).toBe(400);
    const wrong = await app.inject({ method: "POST", url: "/auth/password", headers: { cookie }, payload: { current: "nope", ...NEW } });
    expect(wrong.json().error).toMatch(/current password/);

    // A second browser signed in as admin/admin loses its session when the first one changes them.
    const other = cookieFrom((await login({ login: "admin", password: "admin" })).headers["set-cookie"]);
    const ok = await app.inject({ method: "POST", url: "/auth/password", headers: { cookie }, payload: { current: "admin", ...NEW } });
    expect(ok.json()).toEqual({ login: "ana", mustChange: false });
    expect((await app.inject({ method: "GET", url: "/me", headers: { cookie: other } })).statusCode).toBe(401);

    const state = await app.inject({ method: "GET", url: "/api/state", headers: { cookie } });
    expect(state.statusCode).toBe(200);
    expect(state.json()).toMatchObject({ onboarded: false, bridges: { configured: false } });
    expect((await login({ login: "admin", password: "admin" })).statusCode).toBe(401);
  });

  it("believes forwarded addresses only from this machine or a private network", async () => {
    const fresh = buildApp({ auth: new OwnerAuth(new DatabaseSync(":memory:")) });
    const tryFrom = (remoteAddress: string, forwardedFor: string) => fresh.inject({ method: "POST", url: "/auth/login", remoteAddress, headers: { "x-forwarded-for": forwardedFor }, payload: { login: "admin", password: "x" } });
    // Straight from the internet, a new made-up X-Forwarded-For each time doesn't reset the limit.
    const direct: number[] = [];
    for (let i = 0; i < 12; i++) direct.push((await tryFrom("203.0.113.7", `198.51.100.${i}`)).statusCode);
    expect(direct.slice(10)).toEqual([429, 429]);
    // Through a proxy on a private network, each client address counts on its own.
    expect((await tryFrom("172.18.0.1", "198.51.100.200")).statusCode).toBe(401);
    // A made-up X-Forwarded-Proto from the internet doesn't make the cookie Secure (it would break sign-in over http).
    const r = await fresh.inject({ method: "POST", url: "/auth/login", remoteAddress: "203.0.113.8", headers: { "x-forwarded-proto": "https" }, payload: { login: "admin", password: "admin" } });
    expect(String(r.headers["set-cookie"])).not.toMatch(/; Secure/);
    await fresh.close();
  });

  it("marks the cookie Secure behind an HTTPS proxy", async () => {
    const r = await login(NEW, { "x-forwarded-proto": "https" });
    expect(String(r.headers["set-cookie"])).toMatch(/; Secure/);
  });

  it("refuses writes from another site's pages", async () => {
    const cookie = cookieFrom((await login(NEW)).headers["set-cookie"]);
    const from = (origin: string, host = "inbox.example.org") => app.inject({ method: "POST", url: "/api/rules", headers: { cookie, origin, host, "content-type": "application/json" }, payload: { kind: "never", op: "delete", id: "x" } });
    expect((await from("https://evil.example")).statusCode).toBe(403);
    expect((await from("https://inbox.example.org")).statusCode).not.toBe(403);
    // Behind a proxy that passes the public host along.
    const proxied = await app.inject({ method: "POST", url: "/api/rules", headers: { cookie, origin: "https://inbox.example.org", host: "127.0.0.1:8080", "x-forwarded-host": "inbox.example.org", "content-type": "application/json" }, payload: { kind: "never", op: "delete", id: "x" } });
    expect(proxied.statusCode).not.toBe(403);
  });

  it("makes access keys for /mcp, shown once, and turns them off", async () => {
    const cookie = cookieFrom((await login(NEW)).headers["set-cookie"]);
    const made = await app.inject({ method: "POST", url: "/me/keys", headers: { cookie, "content-type": "application/json" }, payload: { name: "Claude Code" } });
    expect(made.statusCode).toBe(201);
    const { id, key } = made.json() as { id: string; key: string };
    expect(key).toMatch(/^imp_/);
    const list = (await app.inject({ method: "GET", url: "/me/keys", headers: { cookie } })).json().keys;
    expect(list).toEqual([expect.objectContaining({ id, name: "Claude Code" })]);
    expect(JSON.stringify(list)).not.toContain(key);
    const mcp = (k: string) => app.inject({ method: "POST", url: "/mcp", headers: { authorization: `Bearer ${k}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, payload: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
    expect((await mcp(key)).statusCode).toBe(200);
    // The session cookie is not a key.
    expect((await app.inject({ method: "POST", url: "/mcp", headers: { cookie }, payload: {} })).statusCode).toBe(401);
    await app.inject({ method: "POST", url: `/me/keys/${id}/revoke`, headers: { cookie } });
    expect((await mcp(key)).statusCode).toBe(401);
  });

  it("signs out", async () => {
    const cookie = cookieFrom((await login(NEW)).headers["set-cookie"]);
    await app.inject({ method: "POST", url: "/auth/logout", headers: { cookie } });
    expect((await app.inject({ method: "GET", url: "/api/state", headers: { cookie } })).statusCode).toBe(401);
  });

  it("limits failed sign-in attempts per address", async () => {
    const fresh = buildApp({ auth: new OwnerAuth(new DatabaseSync(":memory:")) });
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await fresh.inject({ method: "POST", url: "/auth/login", payload: { login: "admin", password: "x" } })).statusCode);
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes.slice(10)).toEqual([429, 429]);
    await fresh.close();
  });

  it("is open only in development mode, and closed when neither is set", async () => {
    const dev = buildApp({ auth: null, devNoAuth: true });
    expect((await dev.inject({ method: "GET", url: "/api/state" })).statusCode).toBe(200);
    await dev.close();
    const closed = buildApp({ auth: null });
    expect((await closed.inject({ method: "GET", url: "/api/state" })).statusCode).toBe(401);
    await closed.close();
  });
});

describe("the desktop app's 'run it here': no login, but only its own window", () => {
  const local = buildApp({ auth: new OwnerAuth(new DatabaseSync(":memory:")), webDist: web, localApp: { token: "launch-token-123", port: 18999 } });
  afterAll(() => local.close());
  const H = { host: "127.0.0.1:18999" };

  it("the window's launch token becomes its cookie, then the API answers without any login", async () => {
    const r = await local.inject({ method: "GET", url: "/auth/app?token=launch-token-123", headers: H });
    expect(r.statusCode).toBe(302);
    expect(r.headers.location).toBe("/");
    expect(String(r.headers["set-cookie"])).toMatch(/HttpOnly; SameSite=Strict/);
    const cookie = cookieFrom(r.headers["set-cookie"]);
    expect((await local.inject({ method: "GET", url: "/me", headers: { ...H, cookie } })).json()).toEqual({ login: "this computer", mustChange: false, local: true });
    expect((await local.inject({ method: "GET", url: "/api/state", headers: { ...H, cookie } })).statusCode).toBe(200);
    expect((await local.inject({ method: "GET", url: "/api/state", headers: { host: "localhost:18999", cookie } })).statusCode).toBe(200);
  });

  it("refuses a wrong token, no cookie, and admin/admin (there is no login to use)", async () => {
    expect((await local.inject({ method: "GET", url: "/auth/app?token=guess", headers: H })).statusCode).toBe(403);
    expect((await local.inject({ method: "GET", url: "/api/state", headers: H })).statusCode).toBe(401);
    expect((await local.inject({ method: "GET", url: "/api/state", headers: { ...H, cookie: "ainbox_session=guess" } })).statusCode).toBe(401);
    expect((await local.inject({ method: "POST", url: "/auth/login", headers: H, payload: { login: "admin", password: "admin" } })).statusCode).toBe(404);
  });

  it("answers nothing addressed to another name, even with the cookie (DNS rebinding, other machines)", async () => {
    const cookie = "ainbox_session=launch-token-123";
    for (const host of ["evil.example:18999", "127.0.0.1:80", "192.168.1.5:18999", ""]) expect((await local.inject({ method: "GET", url: "/api/state", headers: { host, cookie } })).statusCode).toBe(403);
    expect((await local.inject({ method: "GET", url: "/", headers: { host: "evil.example:18999" } })).statusCode).toBe(403);
  });
});

describe("demo routes (/api/debug resets the whole inbox)", () => {
  const H = { host: "127.0.0.1:18998" };
  const on = async (debugRoutes: boolean) => {
    const a = buildApp({ auth: new OwnerAuth(new DatabaseSync(":memory:")), localApp: { token: "t", port: 18998 }, debugRoutes });
    const cookie = cookieFrom((await a.inject({ method: "GET", url: "/auth/app?token=t", headers: H })).headers["set-cookie"]);
    const post = (url: string) => a.inject({ method: "POST", url, headers: { ...H, cookie, "content-type": "application/json" }, payload: {} });
    const codes = [(await post("/api/debug")).statusCode, (await post("/api/webhooks/whatsapp")).statusCode, (await post("/api/sample")).statusCode];
    await a.close();
    return codes;
  };

  it("are not there unless asked for; the sample workspace stays", async () => {
    const [debug, webhooks, sample] = await on(false);
    expect([debug, webhooks]).toEqual([404, 404]);
    expect(sample).not.toBe(404);
  });

  it("are there with IMPRINT_DEBUG_ROUTES", async () => {
    const [debug, webhooks] = await on(true);
    expect(debug).not.toBe(404);
    expect(webhooks).not.toBe(404);
  });
});

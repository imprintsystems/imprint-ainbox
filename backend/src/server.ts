// The whole inbox behind one port: the web app, the API (after the owner signs in), /mcp for the owner's
// own tools (with an access key), and background loops that keep the inbox current so drafts are
// ready before anyone opens the page.
import { timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { OwnerAuth, WRONG_CURRENT } from "@/auth/owner";
import { inboxConfigured } from "@/config";
import { connectedLogins } from "@/bridges/login";
import { flushStore, saveStore, sqlite } from "@/db/persist";
import { db, log } from "@/db/store";
import { runTimers, settleHandoffs } from "@/engine/executor";
import { failInterruptedSends } from "@/engine/sending";
import { dropEchoedSends } from "@/engine/stitcher";
import { splitAcrossApps } from "@/engine/apps";
import { gmailConnected } from "@/mail/accounts";
import { CHECK_EVERY_MS, syncGmail } from "@/mail/sync";
import { slackConnected, slackSignInPending, syncSlack } from "@/integrations/slack";
import { resortOpen } from "@/integrations/pipeline";
import { handleMcp } from "@/mcp/server";
import { startRemote } from "@/remote/remote";
import { matrixStatus, syncForever } from "@/matrix/client";
import { ROUTES, type Handler } from "@/routes/index";

const DROP_HEADERS = new Set(["host", "connection", "content-length", "transfer-encoding", "keep-alive", "cookie", "authorization"]);
const COOKIE = "ainbox_session";
const SESSION_SECONDS = 30 * 86_400;

export interface AppOptions {
  /** The owner's login. null with devNoAuth only (local development: everything open). */
  auth: OwnerAuth | null;
  devNoAuth?: boolean;
  /** The web app's build (web/dist), served on the same port. */
  webDist?: string | null;
  /**
   * Desktop app, "run it here": no login. The app opens /auth/app?token=<token> in its own window,
   * which turns the token into a cookie; every API call needs it, and every request must be addressed
   * to this machine on this port (so other websites in a browser can't reach the inbox, not even by
   * DNS rebinding). Access keys for /mcp still work.
   */
  localApp?: { token: string; port: number } | null;
  /** /api/debug (simulations, clock skip, reset of the whole inbox) and /api/webhooks (push a made-up
   * message): for development and demos only. On with devNoAuth or IMPRINT_DEBUG_ROUTES=true. */
  debugRoutes?: boolean;
  logger?: boolean;
}

const DEBUG_ROUTES = new Set(["/api/debug", "/api/webhooks/:source"]);

function sameSecret(given: string | undefined, want: string) {
  const a = Buffer.from(given ?? "");
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

function cookieOf(req: FastifyRequest): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === COOKIE) return v.join("=");
  }
  return undefined;
}

/** Failed attempts per client address in a fixed window: past `max`, refuse until the window ends. */
function failureLimiter(max: number, windowMs: number) {
  const hits = new Map<string, { n: number; reset: number }>();
  const current = (key: string) => {
    const h = hits.get(key);
    return h && h.reset >= Date.now() ? h : null;
  };
  return {
    blocked: (key: string) => (current(key)?.n ?? 0) >= max,
    failed(key: string) {
      const h = current(key);
      if (h) return void h.n++;
      hits.set(key, { n: 1, reset: Date.now() + windowMs });
      if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset < Date.now()) hits.delete(k);
    },
  };
}

/**
 * Proxies whose X-Forwarded-For / -Proto / -Host are believed: this machine and private networks (a
 * reverse proxy on the server, Docker's own network). Reached directly from the internet
 * (server_ip:8080), the headers are ignored, so nobody can fake an address to get around the
 * sign-in limit.
 */
export const TRUSTED_PROXIES = "loopback,linklocal,uniquelocal";

/** Our own page's host, as the browser sees it (X-Forwarded-Host from a trusted proxy). */
function hostOf(req: FastifyRequest): string {
  return req.host || "";
}

/** Run one of the engine's web-style handlers (Request -> Response) inside Fastify. */
async function runHandler(handler: Handler, request: FastifyRequest, reply: FastifyReply, params: Record<string, string>) {
  const headers = new Headers();
  for (const [k, v] of Object.entries(request.headers)) if (v !== undefined && !DROP_HEADERS.has(k)) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
  const method = request.method;
  const body = method === "GET" || method === "HEAD" || request.body === undefined ? undefined : JSON.stringify(request.body);
  const req = new Request(`${request.protocol}://${hostOf(request) || "localhost"}${request.url}`, { method, headers, body });
  const res = await handler(req, { params: Promise.resolve(params) });
  reply.status(res.status);
  res.headers.forEach((v, k) => reply.header(k, v));
  if (!res.body) return reply.send();
  if ((res.headers.get("content-type") ?? "").includes("ndjson")) return reply.send(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream));
  return reply.send(Buffer.from(await res.arrayBuffer()));
}

export function buildApp(opts: AppOptions): FastifyInstance {
  const { auth } = opts;
  const local = opts.localApp ?? null;
  const open = !auth && !local && !!opts.devNoAuth;
  const sessionOk = (req: FastifyRequest) => (local ? sameSecret(cookieOf(req), local.token) : !!auth?.sessionValid(cookieOf(req)));
  // Behind the owner's own proxy (HTTPS there): trust its X-Forwarded-* for the client address and https.
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 5 * 1024 * 1024, trustProxy: TRUSTED_PROXIES });
  const signinLimit = failureLimiter(10, 60_000);

  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => {
    if (!body) return done(null, undefined);
    try {
      done(null, JSON.parse(body as string));
    } catch (e) {
      done(e as Error, undefined);
    }
  });

  const setCookie = (req: FastifyRequest, reply: FastifyReply, value: string, maxAge: number) =>
    reply.header("Set-Cookie", `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${req.protocol === "https" ? "; Secure" : ""}`);

  app.addHook("onRequest", async (req, reply) => {
    if (local) {
      const host = String(req.headers.host ?? "").toLowerCase();
      if (host !== `127.0.0.1:${local.port}` && host !== `localhost:${local.port}`) return reply.code(403).send({ error: "Not for this address" });
    }
    // Writes from a browser must come from our own pages (SameSite=Lax already keeps most cross-site POSTs out).
    if (req.method !== "GET" && req.method !== "HEAD" && req.headers.origin) {
      let host = "";
      try {
        host = new URL(req.headers.origin).host;
      } catch {
        /* not a URL */
      }
      if (host !== hostOf(req)) return reply.code(403).send({ error: "Wrong origin" });
    }
    if (open) return;
    const path = req.url.split("?")[0];
    if (path === "/mcp") {
      const h = req.headers.authorization;
      if (auth?.keyValid(h?.startsWith("Bearer ") ? h.slice(7).trim() : undefined)) return;
      return reply.code(401).header("WWW-Authenticate", 'Bearer realm="imprint"').send({ error: "Missing or unknown access key (Memory → Account → New access key)" });
    }
    const guarded = path.startsWith("/api/") || path.startsWith("/me/") || path === "/auth/password";
    if (!guarded) return;
    // Desktop app: Slack's sign-in ends in the owner's browser (no window cookie), for a sign-in started here only.
    if (local && path === "/api/slack/callback" && slackSignInPending(String((req.query as { state?: string }).state ?? ""))) return;
    if (!sessionOk(req)) return reply.code(401).send({ error: "Not signed in" });
    if (local) return;
    // Still admin/admin: only the password change is allowed.
    if (path !== "/auth/password" && auth?.me().mustChange) return reply.code(403).send({ error: "Change the login and password first", mustChange: true });
  });

  app.get("/health", async (_req, reply) => {
    const m = matrixStatus();
    const stale = inboxConfigured() && (!!m.error || !m.lastSyncAt) && Date.now() - (m.lastSyncAt || startedAt) > 120_000;
    return reply.code(stale ? 503 : 200).send({ ok: !stale, matrix: { lastSyncAt: m.lastSyncAt || null, error: m.error ?? null, rooms: m.rooms, chats: m.chats } });
  });

  // ---- the owner's sign-in
  app.get("/me", async (req, reply) => {
    if (open) return { login: "dev", mustChange: false };
    if (!sessionOk(req)) return reply.code(401).send({ error: "Not signed in" });
    if (local) return { login: "this computer", mustChange: false, local: true };
    return auth!.me();
  });

  // The desktop app's window: its launch token becomes the window's cookie, then the inbox.
  app.get("/auth/app", async (req, reply) => {
    if (!local || !sameSecret((req.query as { token?: string }).token, local.token)) return reply.code(403).send({ error: "Not allowed" });
    reply.header("Set-Cookie", `${COOKIE}=${local.token}; Path=/; HttpOnly; SameSite=Strict`);
    return reply.redirect("/", 302);
  });

  app.post("/auth/login", async (req, reply) => {
    if (local) return reply.code(404).send({ error: "This inbox runs in the Imprint app on this computer: open it from the app" });
    if (!auth) return reply.code(404).send({ error: "No sign-in in development mode" });
    if (signinLimit.blocked(req.ip)) return reply.code(429).send({ error: "Too many attempts, try again in a minute" });
    const b = (req.body ?? {}) as { login?: unknown; password?: unknown };
    const session = auth.signIn(String(b.login ?? ""), String(b.password ?? ""));
    if (!session) {
      signinLimit.failed(req.ip);
      return reply.code(401).send({ error: "Wrong login or password" });
    }
    setCookie(req, reply, session, SESSION_SECONDS);
    return auth.me();
  });

  app.post("/auth/logout", async (req, reply) => {
    auth?.signOut(cookieOf(req));
    setCookie(req, reply, "", 0);
    return reply.code(204).send();
  });

  app.post("/auth/password", async (req, reply) => {
    if (!auth || local) return reply.code(404).send({ error: "No sign-in in development mode" });
    if (signinLimit.blocked(req.ip)) return reply.code(429).send({ error: "Too many attempts, try again in a minute" });
    const b = (req.body ?? {}) as { current?: unknown; login?: unknown; password?: unknown };
    const r = auth.change(String(b.current ?? ""), String(b.login ?? "").trim(), String(b.password ?? ""), cookieOf(req));
    if ("error" in r) {
      if (r.error === WRONG_CURRENT) signinLimit.failed(req.ip);
      return reply.code(400).send(r);
    }
    return auth.me();
  });

  // ---- access keys for the owner's own tools (shown once)
  app.get("/me/keys", async () => ({ keys: auth?.listKeys() ?? [] }));
  app.post("/me/keys", async (req, reply) => {
    if (!auth) return reply.code(404).send({ error: "No access keys in development mode" });
    const r = auth.createKey(String(((req.body ?? {}) as { name?: unknown }).name ?? "Access key"));
    return "error" in r ? reply.code(400).send(r) : reply.code(201).send(r);
  });
  app.post("/me/keys/:id/revoke", async (req, reply) => {
    auth?.revokeKey((req.params as { id: string }).id);
    return reply.code(204).send();
  });

  // ---- MCP for Claude Code / Codex: read the inbox, prepare drafts; nothing can be sent
  app.post("/mcp", async (req, reply) => runHandler((r) => handleMcp(r), req, reply, {}));
  app.get("/mcp", async (_req, reply) => reply.code(405).header("Allow", "POST").send({ error: "This MCP endpoint is stateless: POST only" }));

  // ---- the engine's routes
  for (const [url, mod] of ROUTES) {
    if (DEBUG_ROUTES.has(url) && !opts.debugRoutes && !opts.devNoAuth) continue;
    for (const method of ["GET", "POST"] as const) {
      const handler = mod[method] as Handler | undefined;
      if (!handler) continue;
      app.route({ method, url, handler: async (request, reply) => runHandler(handler, request, reply, request.params as Record<string, string>) });
    }
  }

  // ---- the web app. Unknown paths get index.html so the app's own routing works.
  if (opts.webDist && existsSync(join(opts.webDist, "index.html"))) {
    void app.register(fastifyStatic, { root: opts.webDist, index: "index.html", wildcard: false });
    app.setNotFoundHandler((req, reply) => (req.method === "GET" && !req.url.startsWith("/api/") ? reply.sendFile("index.html") : reply.code(404).send({ error: "Not found" })));
  }
  return app;
}

const startedAt = Date.now();

/** Slack, timers and bridge logins once a minute (each sync throttles itself); mail every 10 s (and at once when the server says new mail came). */
function backgroundLoops(signal: AbortSignal) {
  const tick = async () => {
    const store = db();
    try {
      await Promise.all([slackConnected() && syncSlack(store), inboxConfigured() && connectedLogins(store)]);
      runTimers(store);
      settleHandoffs(store);
      saveStore(store);
    } catch (e) {
      log(store, "guard_block", `Background sync failed: ${(e as Error).message}`);
    }
  };
  const t = setInterval(tick, 60_000);
  // Mailboxes: a quick check every CHECK_EVERY_MS; new mail also arrives at once through IDLE (mail/sync.ts).
  let mailBusy = false;
  const mail = async () => {
    if (mailBusy || !gmailConnected()) return;
    mailBusy = true;
    const store = db();
    try {
      await syncGmail(store);
      saveStore(store);
    } catch (e) {
      log(store, "guard_block", `Mail sync failed: ${(e as Error).message}`);
    } finally {
      mailBusy = false;
    }
  };
  const m = setInterval(mail, CHECK_EVERY_MS);
  signal.addEventListener("abort", () => {
    clearInterval(t);
    clearInterval(m);
  });
  void tick();
  void mail();
}

async function main() {
  const devNoAuth = process.env.DEV_NO_AUTH === "true";
  const configured = inboxConfigured();
  if (devNoAuth) console.warn("DEV_NO_AUTH=true: no sign-in, everything is open. Local development only.");
  // The desktop app's "run it here": no login, a launch token instead, and only on this machine.
  const appToken = process.env.AINBOX_APP_TOKEN || null;
  const port = Number(process.env.PORT ?? 3000);
  if (appToken && !["127.0.0.1", "localhost"].includes(process.env.HOST ?? "")) throw new Error("AINBOX_APP_TOKEN needs HOST=127.0.0.1: an inbox without login must not be reachable from other machines");
  const app = buildApp({ auth: devNoAuth ? null : new OwnerAuth(sqlite()), devNoAuth, webDist: process.env.WEB_DIST ?? null, localApp: appToken ? { token: appToken, port } : null, debugRoutes: process.env.IMPRINT_DEBUG_ROUTES === "true", logger: true });
  // Gmail sends held for Undo when the process stopped did not go out: say so, they stay drafts.
  failInterruptedSends(db());
  // Messages sent from Imprint used to show twice (the chat's own copy came back); keep one.
  const twice = dropEchoedSends(db());
  if (twice) log(db(), "dedupe", `Removed ${twice} messages shown twice`);
  // Conversations used to mix apps (one Priya across Gmail and Slack): one per app now, linked.
  splitAcrossApps(db());
  saveStore(db());
  const stop = new AbortController();
  if (configured) void syncForever(stop.signal);
  else app.log.warn("No secrets.json found: running without WhatsApp/LinkedIn (development)");
  backgroundLoops(stop.signal);
  // A sorter switched in .env (IMPRINT_TYPESAFE) sorts the open conversations again, once the first sync settled.
  setTimeout(() => void resortOpen(db()).catch((e: Error) => log(db(), "guard_block", `Sorting failed: ${e.message}`)), 30_000).unref();

  const shutdown = async () => {
    stop.abort();
    flushStore(db());
    await app.close();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  await app.listen({ port, host: process.env.HOST ?? "0.0.0.0" });
  // Desktop app: the phone's calls (through the relay, decrypted in remote.ts) are answered like its window's.
  if (appToken)
    startRemote(async (method, url, headers, body) => {
      const r = await app.inject({ method: method as "GET", url, headers: { ...headers, host: `127.0.0.1:${port}`, cookie: `ainbox_session=${appToken}` }, payload: body });
      return { status: r.statusCode, headers: Object.fromEntries(Object.entries(r.headers).map(([k, v]) => [k, String(v)])), body: r.rawPayload };
    });
}

if (process.argv[1]?.endsWith("server.ts") || process.argv[1]?.endsWith("server.js")) void main().catch((e: Error) => {
  console.error(e.message);
  process.exit(1);
});

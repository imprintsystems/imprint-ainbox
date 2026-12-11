# backend

The inbox engine and the only HTTP server of an inbox: the web app's files, the API, sign-in and `/mcp`. Node 24 + TypeScript + Fastify + SQLite (`node:sqlite`). In the image, `boot` starts it next to the Matrix server and the WhatsApp and LinkedIn bridges (see the root README).

## Run

```sh
pnpm install
pnpm test                     # engine, Matrix mapping, sync, guards, login, sign-in, providers, MCP
pnpm typecheck
pnpm dev                      # http://localhost:3000, no sign-in (DEV_NO_AUTH=true), no WhatsApp/LinkedIn (no secrets.json)
pnpm types                    # writes the API's types into ../web/src/api-types (run after changing the engine's view or types)
```

## HTTP

- `GET /health`: open; 503 when the Matrix sync has been failing for 2 minutes.
- `POST /auth/login { login, password }`, `POST /auth/logout`, `POST /auth/password { current, login, password }`, `GET /me` → `{ login, mustChange }`. One owner: admin/admin until the first sign-in changes them; until then every other route answers 403 `{ mustChange: true }` (`src/auth/owner.ts`).
- `/api/*`: the engine's routes, with the owner's session cookie.
- `GET/POST /me/keys`, `POST /me/keys/:id/revoke`: access keys for the owner's own tools, shown once.
- `POST /mcp` with `Authorization: Bearer imp_...`: MCP (Streamable HTTP, stateless) for Claude Code / Codex. Tools: `needs_you`, `search_chats`, `read_conversation`, `open_promises` (read) and `draft_reply` (a draft in the person's chat, waiting for the owner's Send). Nothing can be sent from MCP.
- `GET /api/settings/providers`, `POST /api/settings/providers { task, choice }`, `POST /api/settings/test { task }`: who does drafts, sorting and embeddings (`src/settings/providers.ts`).
- `POST /api/connect/whatsapp/start` → `GET /api/connect/whatsapp/status` every 2 s: `{ state: "queued" | "qr" | "connected" | "failed", qr?, name?, error? }`. `POST /api/connect/linkedin/start { curl }` (the pasted "Copy as cURL" of a linkedin.com request). `/cancel` and `/disconnect` for both.
- Every other path: the web app (`WEB_DIST`), `index.html` for unknown ones.

## Layout

```
src/server.ts        Fastify, sign-in, origin check, /mcp, web app, background loops
src/auth/            the owner's login, sessions, access keys
src/settings/        model choices per task
src/routes/          the engine's routes (web Request -> Response)
src/matrix/          rooms.ts (pure: Matrix events -> signals), client.ts (sync loop, send)
src/bridges/         login.ts (QR, cookies, logout), lock.ts (one first import at a time), names.ts
src/engine/ src/db/  people, sorting, drafts, guards, learning, Shadow Mode, promises; SQLite
src/integrations/    gmail, slack, claude (drafts: Anthropic, Claude Code, Codex, model server), llm, typesafe, pipeline
src/labels/          learned Gmail labels (embeddings, logistic regression)
```

Every send goes through `src/db/guards.ts`; personal contacts never reach the CRM or work rules.

# web

The app: sign in, then the inbox. React 19 + Vite + Tailwind 4. The backend serves the build (`dist/`) on the same port as the API.

## Run

```sh
pnpm install
pnpm build        # type check + dist/
pnpm dev          # http://localhost:5180, proxies /api /auth /me /mcp to the backend on :3000 (BACKEND_URL)
pnpm test
```

With the backend's `pnpm dev` (no sign-in), the app opens straight on the inbox.

## Talks to

- `GET /me`: 401 → the sign-in screen (`src/root.tsx`); `mustChange` → choose your own login and password (`src/components/login-forms.tsx`); else the inbox.
- `/api/*`: the engine. A 401, or a 403 with `mustChange`, sends you back to sign-in.
- `/auth/*`, `/me/keys`: sign-in, sign out, change the login, access keys for Claude Code (Memory → Account).
- Memory → Models (`src/components/models.tsx`): who does drafts, sorting and embeddings.

## Types from the backend

`src/api-types/` is generated from the backend (`pnpm types` here or there): the screens import `@/engine/types` and `@/engine/view` and get the backend's real types, so a change in `/api/state` shows up as a type error here. Regenerate after backend changes and commit the result. The two runtime pieces the screens need from the engine are copied in `src/lib/shared.ts` and `src/lib/instructions.ts`.

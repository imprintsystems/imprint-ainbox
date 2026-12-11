# Imprint inbox (self-hosted)

One inbox for WhatsApp, LinkedIn, Gmail and Slack that learns how you work and has replies ready. Nothing goes out until you press Send. It runs on your own machine. The only outside services it talks to are the apps you connect and the models you choose.

## Run it

```sh
docker build -t imprint-ainbox .
docker run -d --name ainbox --restart unless-stopped \
  -v ./ainbox-data:/data -p 8080:8080 imprint-ainbox
```

Open http://localhost:8080 and sign in with **admin** / **admin**. You'll be asked to choose your own login and password before anything else. Do this right after starting the container: until you do, anyone who can reach the page could do it first.

To use it from your phone or from anywhere, point a domain at the machine and put your own HTTPS reverse proxy in front of port 8080. Caddy, for example:

```
inbox.example.org {
    reverse_proxy 127.0.0.1:8080
}
```

Then set `PUBLIC_URL=https://inbox.example.org` (needed for Slack sign-in and the optional Google sign-in). All settings are in [.env.example](.env.example): `docker run --env-file .env ...`.

**Sending is off by default** (`DRY_RUN=true`): replies stay in Imprint so you can see what it would do. Start with `-e DRY_RUN=false` when you trust it.

## Or on your computer, no server

The desktop app ([desktop/](desktop/)) runs the same inbox in the background on your computer (Linux, Mac with Apple Silicon): open it, choose "Run it on this computer", connect your apps. Keep it running to get your messages; closing the window keeps it in the tray. It can also simply show your own server's inbox ("I have a server"). Reaching it from your phone is coming.

## What's inside

One container, four programs, started and watched by `boot`:

| Program | What it does | Listens on |
|-|-|-|
| Tuwunel | Matrix server the bridges need | 127.0.0.1:6167 (inside only) |
| mautrix-whatsapp | WhatsApp, as a linked device (QR code in the app) | 127.0.0.1:29318 (inside only) |
| mautrix-linkedin | LinkedIn, with your browser's cookies | 127.0.0.1:29341 (inside only) |
| backend | the inbox engine, the web app, `/mcp` | 0.0.0.0:8080 |

Everything is stored in `/data`: chats, drafts, what Imprint learned, your sign-ins to each app, model settings. Back up that folder to keep it; delete it to start over. A heavy account (hundreds of WhatsApp chats) uses about 650 MiB of memory once running, 2+ GiB during the first import, and about 1 GB of disk, plus your mail.

## Mail

Memory → Connected → **Add a mail account**, like Thunderbird: your address and password. Imprint looks up the server settings (your provider's own settings file, then Thunderbird's public database with only your domain, then your domain's mail server, then a guess) and logs in over IMAP and SMTP before saving anything. You can always type the settings yourself.

- **Gmail** needs an [app password](https://myaccount.google.com/apppasswords) (2-Step Verification on), not your normal password. Or, if you set up your own Google OAuth client (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`), "Sign in with Google".
- Everything is read: Gmail's All Mail, or every folder but Trash, Spam and Drafts elsewhere. The last 14 days become conversations; older mail is imported in the background (text only) for "Show earlier mail", Newsletters and learned labels.
- New mail arrives within seconds (the server tells Imprint).
- Replies are saved in the account's Drafts, so you see them in your other mail apps. **Send** waits 5 seconds (Undo), then goes out over SMTP from that account, with a copy in Sent.
- Learned labels work on Gmail only for now, written back as Gmail labels.
- Outlook / Microsoft 365 isn't supported yet (it needs Microsoft sign-in).

## Models

Memory → **Models** picks who does each job. Each is chosen on its own and each says where your messages go:

- **Drafts**: off, a model server (Ollama, llama.cpp, vLLM...), the Anthropic API, Claude Code or Codex logged in on the machine running the inbox.
- **Sorting**: simple rules (no model), a model server, or TypeSafe.
- **Embeddings** (learned Gmail labels): off, text-embeddings-inference, or an OpenAI-style `/v1/embeddings` server.

**Test** sends one tiny request to the choice you saved.

## Claude Code and Codex

Memory → Account → **New access key** gives you a line to run once:

```sh
claude mcp add --transport http imprint https://inbox.example.org/mcp --header "Authorization: Bearer imp_..."
```

Your agent can then read the inbox and prepare drafts. It can't send anything: every draft waits for you.

## Develop

```sh
pnpm install
pnpm test           # backend, web and boot unit tests
pnpm typecheck
pnpm e2e            # builds the image and checks the whole thing in Docker
pnpm --filter @ainbox/backend dev   # backend on :3000 without sign-in, no WhatsApp/LinkedIn
pnpm --filter @ainbox/web dev       # web app on :5180, talking to that backend
```

- `backend/` is the engine and HTTP server (Node 24, Fastify, SQLite). See [backend/README.md](backend/README.md) and [backend/KNOWN_ISSUES.md](backend/KNOWN_ISSUES.md).
- `web/` is the app (React, Vite, Tailwind). See [web/README.md](web/README.md).
- `boot/` does the first-start setup and runs the four programs.
- `desktop/` is the desktop app (Tauri). See [desktop/README.md](desktop/README.md).

## License

AGPL-3.0 (see [LICENSE](LICENSE)). The WhatsApp and LinkedIn bridges are [mautrix](https://github.com/mautrix) projects, also AGPL-3.0, shipped unmodified. Tuwunel is Apache-2.0.

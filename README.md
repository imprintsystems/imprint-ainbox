# AInbox (self-hosted)

One inbox for WhatsApp, LinkedIn, Gmail and Slack that learns how you work and has replies ready. Nothing goes out until you press Send. It runs on your own machine. The only outside services it talks to are the apps you connect and the models you choose.

## Self host

On a Linux server or computer with Docker (and its Compose plugin: `curl -fsSL https://get.docker.com | sh` installs both). It needs about 2 GiB of memory during the first WhatsApp import, then about 650 MiB.

```sh
mkdir ainbox && cd ainbox
curl -fsSLO https://raw.githubusercontent.com/imprintsystems/imprint-ainbox/main/compose.yaml
curl -fsSL https://raw.githubusercontent.com/imprintsystems/imprint-ainbox/main/.env.example -o .env
nano .env              # optional: the port (AINBOX_PORT, 8080), and every other setting explained
docker compose up -d
```

Open http://<server ip>:8080 (or the port you chose) and sign in with **admin** / **admin**. You'll be asked to choose your own login and password before anything else. Do this right after starting it: until you do, anyone who can reach the page could do it first.

That address is plain HTTP: your password and messages cross the network unencrypted. Fine at home or over a VPN; for the open internet, use HTTPS (below).

Everything AInbox keeps is in `./data` in that folder (chats, drafts, what it learned, your sign-ins to each app). Back it up to keep it; delete it to start over.

| To | Run, in that folder |
|-|-|
| See what it does | `docker compose logs -f` |
| Update (back up `./data` first) | `docker compose pull && docker compose up -d` |
| Stop / start again | `docker compose down` / `docker compose up -d` |
| Apply a change in `.env` | `docker compose up -d` |

**Sending is off at first** (`DRY_RUN=true` in `.env`): replies stay in AInbox so you can see what it would do. Set `DRY_RUN=false` and run `docker compose up -d` when you trust it.

### HTTPS with your own domain

Point a domain at the machine and put an HTTPS reverse proxy in front of the inbox. Caddy, for example:

```
inbox.example.org {
    reverse_proxy 127.0.0.1:8080
}
```

Then set `PUBLIC_URL=https://inbox.example.org` in `.env` (needed for Slack sign-in and the optional Google sign-in) and run `docker compose up -d`. To make the HTTPS address the only way in, change the port line in `compose.yaml` to `"127.0.0.1:${AINBOX_PORT:-8080}:8080"`.

### Without Compose

```sh
docker run -d --name ainbox --restart unless-stopped --env-file .env \
  -v ./ainbox-data:/data -p 8080:8080 ghcr.io/imprintsystems/imprint-ainbox:latest
```

Or build the image yourself from this repository: `docker build -t ghcr.io/imprintsystems/imprint-ainbox:latest .`

## Or on your computer, no server

The desktop app, **AInbox** ([desktop/](desktop/)), runs the same inbox in the background on your computer (Linux, Mac with Apple Silicon): open it, choose "Run it on this computer", connect your apps. Keep it running to get your messages; closing the window keeps it in the tray. It can also simply show your own server's inbox ("I have a server").

Mac: download it from [ainbox.imprintsystems.ai](https://ainbox.imprintsystems.ai) or the [Releases](https://github.com/imprintsystems/imprint-ainbox/releases). Linux (x86_64), for your user only, no sudo:

```sh
curl -fsSL https://ainbox.imprintsystems.ai/install.sh | sh                    # install or update
curl -fsSL https://ainbox.imprintsystems.ai/install.sh | sh -s -- --uninstall  # remove (keeps your data)
```

It installs the AppImage from the latest release in `~/.local/share/ainbox`, with a menu entry and an `ainbox` command ([install.sh](install.sh)). The app then updates itself. AppImages need FUSE 2 (`libfuse2t64` on Ubuntu 24.04+): the script tells you if it is missing. The `.deb` is in the Releases too; it updates from the tray and asks for your password.

**From your phone**: in the app, Memory → Account → **Your phone** → Turn on: sign in with Google (an account on our relay service), choose a **6-digit code**. Then open ainbox.imprintsystems.ai on the phone, sign in, type the code once. The computer checks it (one try every 30 seconds) and warns you of every wrong one, here and by mail. Everything between the phone and the computer is end-to-end encrypted with a key only they hold ([remote/](remote/)); our relay passes it along without being able to read it. The computer has to be on. One computer per account for now.

## What's inside

One container, four programs, started and watched by `boot`:

| Program | What it does | Listens on |
|-|-|-|
| Tuwunel | Matrix server the bridges need | 127.0.0.1:6167 (inside only) |
| mautrix-whatsapp | WhatsApp, as a linked device (QR code in the app) | 127.0.0.1:29318 (inside only) |
| mautrix-linkedin | LinkedIn, with your browser's cookies | 127.0.0.1:29341 (inside only) |
| backend | the inbox engine, the web app, `/mcp` | 0.0.0.0:8080 |

Everything is stored in `/data`: chats, drafts, what AInbox learned, your sign-ins to each app, model settings. Back up that folder to keep it; delete it to start over. A heavy account (hundreds of WhatsApp chats) uses about 650 MiB of memory once running, 2+ GiB during the first import, and about 1 GB of disk, plus your mail.

## Mail

Memory → Connected → **Add a mail account**, like Thunderbird: your address and password. AInbox looks up the server settings (your provider's own settings file, then Thunderbird's public database with only your domain, then your domain's mail server, then a guess) and logs in over IMAP and SMTP before saving anything. You can always type the settings yourself.

- **Gmail** needs an [app password](https://myaccount.google.com/apppasswords) (2-Step Verification on), not your normal password. Or, if you set up your own Google OAuth client (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`), "Sign in with Google".
- Everything is read: Gmail's All Mail, or every folder but Trash, Spam and Drafts elsewhere. The last 14 days become conversations; older mail is imported in the background (text only) for "Show earlier mail", Newsletters and learned labels.
- New mail arrives within seconds (the server tells AInbox).
- Replies are saved in the account's Drafts, so you see them in your other mail apps. **Send** waits 5 seconds (Undo), then goes out over SMTP from that account, with a copy in Sent.
- Learned labels work on Gmail only for now, written back as Gmail labels.
- Outlook / Microsoft 365 isn't supported yet (it needs Microsoft sign-in).

## Slack

A self-hosted server uses **your own Slack app**, so nobody else (Imprint included) can use it: Memory → Connected → Slack → **Set up Slack** shows a ready manifest with your callback (`<PUBLIC_URL>/api/slack/callback`). Create the app from it at api.slack.com/apps, then start the inbox with `SLACK_CLIENT_ID=<its client id>`.

The desktop app uses **Imprint's Slack app**: the sign-in opens in your browser and comes back to your computer through Imprint's relay (it passes on a one-time code that is useless without the secret your computer keeps; your token and messages stay on your computer). As the app's owner, Imprint could in principle change the app's settings to receive Slack events; the button says "Uses Imprint's Slack app".

## Models

Memory → **Models** picks who does each job. Each is chosen on its own and each says where your messages go:

- **Drafts**: off, a model server (Ollama, llama.cpp, vLLM...), the Anthropic API, Claude Code or Codex logged in on the machine running the inbox.
- **Sorting**: simple rules (no model), a model server, or TypeSafe.
- **Embeddings** (learned Gmail labels): off, text-embeddings-inference, or an OpenAI-style `/v1/embeddings` server.

**Test** sends one tiny request to the choice you saved.

## Claude Code and Codex

Memory → Account → **New access key** gives you a line to run once:

```sh
claude mcp add --transport http ainbox https://inbox.example.org/mcp --header "Authorization: Bearer imp_..."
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
- `remote/` is the phone's end-to-end encryption. See [remote/README.md](remote/README.md).

## License

AGPL-3.0 (see [LICENSE](LICENSE)). The WhatsApp and LinkedIn bridges are [mautrix](https://github.com/mautrix) projects, also AGPL-3.0, shipped unmodified. Tuwunel is Apache-2.0.

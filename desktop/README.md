# desktop

Imprint on your computer (Linux, macOS on Apple Silicon). Tauri 2.

- **First launch** (`chooser/index.html`): "I have a server" (the window then shows that server's inbox) or "Run it on this computer".
- **Run it here**: the app starts the same programs as the server image in the background (the Matrix server, the WhatsApp and LinkedIn bridges, the inbox) through `boot`, on free ports on 127.0.0.1, with its data in the app's data folder (`~/.local/share/ai.imprint.inbox/inbox` on Linux, `~/Library/Application Support/ai.imprint.inbox/inbox` on macOS) and its log in `logs/runtime.log` there. No login: the app opens the inbox with a launch token that becomes its window's cookie, and the inbox answers nothing addressed to another name (`backend/src/server.ts`, `localApp`).
- **Tray / menu bar**: status, Open Imprint, Change setup…, Test mode (nothing is sent; on at first), Start at login (turned on at the first setup), Check for updates, Quit. Closing the window keeps the app running: messages only arrive while it runs. If the background crashes, the app stops what it left and starts it again.

- **Updates** (`src/update.rs`): checks GitHub Releases' `latest.json` a minute after start and every 6 hours. Mac and AppImage install in the background and restart into the new version the next time the window is closed (or at once: tray → Restart to update). A .deb asks for the computer's password, so it updates only from the tray. Only packages signed with the updater key are installed (public key in `tauri.conf.json`, private key `~/.tauri/imprint-inbox-updater.key` and the repository secret `TAURI_SIGNING_PRIVATE_KEY`). Releasing: push a tag `v1.2.3` (`.github/workflows/desktop.yml` builds, signs, writes `latest.json` with `scripts/latest-json.ts`, and publishes the Release). The repository must be public for apps to download it.

## Build

```sh
pnpm install                       # at the root
node scripts/runtime.ts            # src-tauri/runtime: Node, Matrix server, bridges, inbox (Linux: needs Docker)
cd src-tauri && cargo build        # the app (debug)
node test/e2e.ts                   # the real app under xvfb-run: run it here, crash, restart, my server
pnpm exec tauri build --bundles deb,appimage   # Linux packages
```

macOS: see `.github/workflows/desktop.yml` (Tuwunel has no macOS build and is compiled there; the bridges' own macOS releases are checked against their checksums). The macOS package is not signed yet: macOS asks for confirmation the first time (right-click → Open).

`src-tauri/src/local.rs` starts and stops the background, `main.rs` holds the window, the tray and the setup commands, `config.rs` the choice. Test hooks: `IMPRINT_DESKTOP_CONFIG_DIR`, `IMPRINT_DESKTOP_DATA_DIR`, `IMPRINT_DESKTOP_RUNTIME`, `IMPRINT_DESKTOP_CHOICE` (`local` or `server=<url>`), `IMPRINT_DESKTOP_NO_AUTOSTART`.

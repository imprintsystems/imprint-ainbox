# desktop

AInbox, the desktop app (named so it never collides with the separate Imprint app), on your computer (Linux, macOS on Apple Silicon, Windows x64). Tauri 2.

- **First launch** (`chooser/index.html`): "I have a server" (the window then shows that server's inbox) or "Run it on this computer".
- **Run it here**: the app starts the same programs as the server image in the background (the Matrix server, the WhatsApp and LinkedIn bridges, the inbox) through `boot`, on free ports on 127.0.0.1, with its data in the app's data folder (`~/.local/share/ai.ainbox.desktop/inbox` on Linux, `~/Library/Application Support/ai.ainbox.desktop/inbox` on macOS) and its log in `logs/runtime.log` there. No login: the app opens the inbox with a launch token that becomes its window's cookie, and the inbox answers nothing addressed to another name (`backend/src/server.ts`, `localApp`).
- **Tray / menu bar**: status, Open AInbox, Change setup…, Test mode (nothing is sent; off at first), Start at login (turned on at the first setup), Check for updates, Quit. Closing the window keeps the app running: messages only arrive while it runs. If the background crashes, the app stops what it left and starts it again.

- **Updates** (`src/update.rs`): checks GitHub Releases' `latest.json` a minute after start and every 6 hours. Mac and AppImage install in the background and restart into the new version the next time the window is closed (or at once: tray → Restart to update). A .deb asks for the computer's password, so it updates only from the tray. Only packages signed with the updater key are installed (public key in `tauri.conf.json`, private key `~/.tauri/ainbox-updater.key` and the repository secret `TAURI_SIGNING_PRIVATE_KEY`). Releasing: push a tag `v1.2.3` (`.github/workflows/desktop.yml` builds, signs, writes `latest.json` with `scripts/latest-json.ts`, and publishes the Release). The repository must be public for apps to download it.

## Build

```sh
pnpm install                       # at the root
node scripts/runtime.ts            # src-tauri/runtime: Node, Matrix server, bridges, inbox (Linux: needs Docker)
cd src-tauri && cargo build        # the app (debug)
node test/e2e.ts                   # the real app under xvfb-run: run it here, crash, restart, my server
pnpm exec tauri build --bundles deb,appimage   # Linux packages
```

Windows (x64): nobody publishes Windows builds of the Matrix server or the bridges, so they are compiled from the pinned tags (Tuwunel `v2.1.0`, mautrix `v0.2611.0`). Needs Rust with the MSVC tools, LLVM (`LIBCLANG_PATH`), CMake, Go and a MinGW gcc (the bridges' SQLite is cgo):

```sh
# Tuwunel: jemalloc, io_uring and systemd don't exist on Windows; a local-only server needs none of the rest
cargo build --release --locked -p tuwunel --no-default-features --features brotli_compression,gzip_compression,zstd_compression,lz4_compression,bzip2_compression,element_hacks,markdown,media_thumbnail,url_preview,release_max_log_level
# each bridge (whatsapp, linkedin): pure-Go olm, cgo for SQLite
CGO_ENABLED=1 go build -tags goolm -o mautrix-whatsapp.exe ./cmd/mautrix-whatsapp
```

Put the three `.exe` in one folder, then `AINBOX_WINDOWS_BINS=<folder> node scripts/runtime.ts win32-x64` and `pnpm exec tauri build --bundles nsis` (an installer for the current user, no admin rights). On Windows, stopping is not gentle: boot's programs are terminated (there is no SIGTERM), and a Job Object takes the place of the process group, so nothing outlives the app.

macOS: see `.github/workflows/desktop.yml` (Tuwunel has no macOS build and is compiled there; the bridges' own macOS releases are checked against their checksums, and the libolm they load is compiled beside them, so CMake is needed). CI's macOS package is not signed: macOS asks for confirmation the first time (right-click → Open). A signed, notarized build on a Mac with a Developer ID: `node scripts/runtime.ts darwin-arm64` (with `AINBOX_TUWUNEL_MACOS`), `scripts/sign-macos.sh` (the bundled programs, hardened runtime; Node gets the JIT entitlements in `src-tauri/macos/node.entitlements`), `CI=true APPLE_SIGNING_IDENTITY=... pnpm exec tauri build --bundles app,dmg` (`CI=true` skips the .dmg's Finder styling, which needs Automation permission), then `xcrun notarytool submit` and `xcrun stapler staple` on the .dmg. `node test/e2e.ts` runs on macOS too (no xvfb); `AINBOX_DESKTOP_BIN=.../AInbox.app/Contents/MacOS/ainbox` tests the built app.

`src-tauri/src/local.rs` starts and stops the background, `main.rs` holds the window, the tray and the setup commands, `config.rs` the choice. Test hooks: `AINBOX_DESKTOP_CONFIG_DIR`, `AINBOX_DESKTOP_DATA_DIR`, `AINBOX_DESKTOP_RUNTIME`, `AINBOX_DESKTOP_CHOICE` (`local` or `server=<url>`), `AINBOX_DESKTOP_NO_AUTOSTART`.

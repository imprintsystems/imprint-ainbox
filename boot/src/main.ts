// Starts a whole inbox on one machine: the Matrix server (Tuwunel), the WhatsApp and LinkedIn bridges
// and the backend (which also serves the web app). Prepares what is missing on the first start,
// restarts any program that stops, and stops them all, backend first, on SIGTERM.
import { BRIDGES } from "./bridges.ts";
import { layoutFromEnv, matrixUrl, paths, type Layout } from "./layout.ts";
import { serverUp } from "./matrix.ts";
import { exportContactNames } from "./names.ts";
import { bootState, makeFolders, prepareBridges, writeSecrets } from "./setup.ts";
import { Program, type Log } from "./supervisor.ts";

const log: Log = (line) => process.stdout.write(`${line}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Only what a program needs from our environment; the backend gets all of it (its settings live there). */
function baseEnv(): NodeJS.ProcessEnv {
  const { PATH, HOME, TZ, LANG } = process.env;
  // Windows programs need these to run at all (Go's networking and crypto load system DLLs through
  // SystemRoot; temp files and the user's folders come from the others).
  const win =
    process.platform === "win32"
      ? Object.fromEntries(["SystemRoot", "SystemDrive", "windir", "TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "PATHEXT", "ComSpec"].map((k) => [k, process.env[k]]))
      : {};
  return Object.fromEntries(Object.entries({ PATH, HOME, TZ, LANG, ...win }).filter(([, v]) => v !== undefined));
}

export function programs(l: Layout, registrationToken: string) {
  const p = paths(l);
  const tuwunel = new Program(
    {
      name: "matrix",
      cmd: l.bin.tuwunel,
      args: [],
      cwd: p.tuwunel,
      env: {
        ...baseEnv(),
        TUWUNEL_SERVER_NAME: l.server,
        TUWUNEL_DATABASE_PATH: p.tuwunel,
        TUWUNEL_ADDRESS: '["127.0.0.1"]',
        TUWUNEL_PORT: String(l.matrixPort),
        TUWUNEL_ALLOW_FEDERATION: "false",
        TUWUNEL_ALLOW_REGISTRATION: "true",
        TUWUNEL_REGISTRATION_TOKEN: registrationToken,
        TUWUNEL_APPSERVICE_DIR: p.appservices,
      },
    },
    log,
  );
  const bridges = BRIDGES.map((b) => new Program({ name: b, cmd: l.bin[b], args: ["-c", "config.yaml"], cwd: p.bridge(b), env: baseEnv() }, log));
  const backend = new Program(
    {
      name: "backend",
      cmd: l.bin.node,
      args: ["--enable-source-maps", l.backendEntry],
      cwd: p.backend,
      env: {
        ...process.env,
        NODE_ENV: "production",
        INBOX_DIR: l.dataDir,
        DATA_DIR: p.backend,
        LOCKS_DIR: p.locks,
        MATRIX_URL: matrixUrl(l),
        WHATSAPP_BRIDGE_URL: `http://127.0.0.1:${l.bridgePorts.whatsapp}`,
        LINKEDIN_BRIDGE_URL: `http://127.0.0.1:${l.bridgePorts.linkedin}`,
        PORT: String(l.port),
        HOST: process.env.HOST ?? "0.0.0.0",
        AINBOX_IMPRINT_DAEMON: process.env.AINBOX_IMPRINT_DAEMON ?? "off",
        ...(l.webDist ? { WEB_DIST: l.webDist } : {}),
      },
    },
    log,
  );
  return { tuwunel, bridges, backend };
}

async function main() {
  const l = layoutFromEnv();
  log(`[boot] data in ${l.dataDir}, web and API on port ${l.port}`);
  makeFolders(l);
  const state = bootState(l);
  await prepareBridges(l, log, state);

  const { tuwunel, bridges, backend } = programs(l, state.registrationToken);
  let stopping = false;
  const stopAll = async () => {
    if (stopping) return;
    stopping = true;
    log("[boot] stopping");
    await backend.stop();
    await Promise.all(bridges.map((b) => b.stop()));
    await tuwunel.stop();
    process.exit(0);
  };
  process.on("SIGTERM", () => void stopAll());
  process.on("SIGINT", () => void stopAll());
  // Started by the desktop app: when the app goes away (quit or crash), its end of our stdin closes.
  if (process.env.AINBOX_PARENT_WATCH === "stdin") {
    process.stdin.on("end", () => void stopAll());
    process.stdin.on("close", () => void stopAll());
    process.stdin.resume();
  }

  tuwunel.start();
  const deadline = Date.now() + 5 * 60_000;
  while (!(await serverUp(matrixUrl(l)))) {
    if (stopping) return;
    if (Date.now() > deadline) throw new Error("The Matrix server did not come up in 5 minutes");
    await sleep(500);
  }
  await writeSecrets(l, state, log);
  for (const b of bridges) b.start();
  backend.start();
  log(`[boot] running`);

  // The names saved in the owner's phone contacts, for the backend (see names.ts).
  const names = () => {
    try {
      exportContactNames(l);
    } catch (e) {
      log(`[boot] contact names not exported: ${(e as Error).message}`);
    }
  };
  setTimeout(names, 60_000).unref();
  setInterval(names, 10 * 60_000).unref();
}

// Run directly (node src/main.ts), or bundled into the desktop app (boot.mjs).
if (/(main\.ts|boot\.mjs)$/.test(process.argv[1] ?? "")) {
  main().catch((e: Error) => {
    log(`[boot] failed: ${e.message}`);
    process.exit(1);
  });
}

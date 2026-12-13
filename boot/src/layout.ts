// Where everything lives and listens. The server image uses the defaults; the desktop app (later)
// sets the binaries, the data folder and the ports through the same environment variables.
import { join, resolve } from "node:path";
import type { Bridge } from "./bridges.ts";

export interface Layout {
  dataDir: string;
  /** The Matrix server's name. Fixed at first start: user ids contain it. */
  server: string;
  matrixPort: number;
  bridgePorts: Record<Bridge, number>;
  /** The web app and API, the only port reachable from outside. */
  port: number;
  bin: { tuwunel: string; node: string } & Record<Bridge, string>;
  backendEntry: string;
  webDist: string | null;
  /** What the owner's phone lists under WhatsApp's linked devices. */
  deviceName: string;
}

const num = (v: string | undefined, d: number) => (v && Number.isInteger(Number(v)) ? Number(v) : d);

export function layoutFromEnv(env: NodeJS.ProcessEnv = process.env): Layout {
  return {
    dataDir: resolve(env.AINBOX_DATA ?? "/data"),
    server: env.AINBOX_SERVER_NAME ?? "ainbox.local",
    matrixPort: num(env.AINBOX_MATRIX_PORT, 6167),
    bridgePorts: { whatsapp: num(env.AINBOX_WHATSAPP_PORT, 29318), linkedin: num(env.AINBOX_LINKEDIN_PORT, 29341) },
    port: num(env.PORT, 8080),
    bin: {
      tuwunel: env.AINBOX_TUWUNEL_BIN ?? "/usr/bin/tuwunel",
      whatsapp: env.AINBOX_WHATSAPP_BIN ?? "/usr/bin/mautrix-whatsapp",
      linkedin: env.AINBOX_LINKEDIN_BIN ?? "/usr/bin/mautrix-linkedin",
      node: env.AINBOX_NODE_BIN ?? process.execPath,
    },
    backendEntry: env.AINBOX_BACKEND_ENTRY ?? "/app/backend/dist/server.js",
    webDist: env.AINBOX_WEB_DIST ?? "/app/web/dist",
    deviceName: env.AINBOX_DEVICE_NAME?.trim() || "Imprint inbox",
  };
}

export const paths = (l: Layout) => ({
  boot: join(l.dataDir, "boot.json"),
  secrets: join(l.dataDir, "secrets.json"),
  tuwunel: join(l.dataDir, "tuwunel"),
  appservices: join(l.dataDir, "appservices"),
  backend: join(l.dataDir, "backend"),
  locks: join(l.dataDir, "locks"),
  bridge: (b: Bridge) => join(l.dataDir, b),
});

export const matrixUrl = (l: Layout) => `http://127.0.0.1:${l.matrixPort}`;


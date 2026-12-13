// What has to exist before the programs start, made once and kept in the data folder:
// the Matrix server's registration token, each bridge's config and registration, the owner's
// Matrix account, and secrets.json for the backend. Every step checks what is already there,
// so a start that was stopped halfway finishes the job next time.
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { BRIDGES, bridgeUrl, doublePuppetRegistration, patchBridgeConfig, patchRegistration, type Bridge } from "./bridges.ts";
import { matrixUrl, paths, type Layout } from "./layout.ts";
import { registerOwner } from "./matrix.ts";
import { runOnce } from "./supervisor.ts";

export interface BootState {
  registrationToken: string;
  /** Lets the bridges act as the owner on our own server (double puppeting). Added later: absent in older data. */
  doublePuppet?: { asToken: string; hsToken: string };
  ownerPassword: string;
}

/** The shape the backend reads (backend/src/config.ts). */
export interface InboxSecrets {
  ownerUserId: string;
  ownerPassword: string;
  ownerAccessToken: string;
  bridges: Record<Bridge, { appserviceId: string; asToken: string; provisioningSecret: string; url: string }>;
}

const token = () => randomBytes(32).toString("base64url");

export function writePrivate(path: string, content: string) {
  writeFileSync(path, content, { mode: 0o600 });
  chmodSync(path, 0o600);
}

export function makeFolders(l: Layout) {
  const p = paths(l);
  for (const dir of [l.dataDir, p.tuwunel, p.appservices, p.backend, p.locks, ...BRIDGES.map(p.bridge)]) mkdirSync(dir, { recursive: true, mode: 0o700 });
}

export function bootState(l: Layout): BootState {
  const file = paths(l).boot;
  if (existsSync(file)) {
    const old = JSON.parse(readFileSync(file, "utf8")) as BootState;
    if (old.doublePuppet) return old;
    const next = { ...old, doublePuppet: { asToken: token(), hsToken: token() } };
    writePrivate(file, JSON.stringify(next, null, 2));
    return next;
  }
  const state = { registrationToken: token(), ownerPassword: token(), doublePuppet: { asToken: token(), hsToken: token() } };
  writePrivate(file, JSON.stringify(state, null, 2));
  return state;
}

/**
 * Each bridge's config.yaml (made from its own example the first time, our changes applied on every
 * start) and registration.yaml (made once: it holds the tokens), copied where the Matrix server reads it.
 */
export async function prepareBridges(l: Layout, log: (s: string) => void, state?: BootState) {
  const p = paths(l);
  const dp = state?.doublePuppet;
  // Read by the Matrix server at start, next to the bridges' own registrations.
  if (dp) writePrivate(join(p.appservices, "doublepuppet.yaml"), doublePuppetRegistration(l.server, dp.asToken, dp.hsToken));
  for (const b of BRIDGES) {
    const dir = p.bridge(b);
    const cfg = join(dir, "config.yaml");
    const reg = join(dir, "registration.yaml");
    if (!existsSync(cfg)) {
      log(`[boot] ${b}: writing its config`);
      await runOnce(l.bin[b], ["-c", cfg, "-e"], dir);
    }
    writePrivate(cfg, patchBridgeConfig(readFileSync(cfg, "utf8"), b, { server: l.server, matrixUrl: matrixUrl(l), port: l.bridgePorts[b], dir, doublePuppetToken: dp?.asToken, deviceName: l.deviceName }));
    if (!existsSync(reg)) {
      log(`[boot] ${b}: registering with the Matrix server`);
      // Fills in as_token, hs_token and the provisioning secret in config.yaml, and writes the registration.
      await runOnce(l.bin[b], ["-g", "-c", cfg, "-r", reg], dir);
    }
    writePrivate(join(p.appservices, `${b}.yaml`), patchRegistration(readFileSync(reg, "utf8"), l.bridgePorts[b]));
  }
}

function bridgeSecrets(l: Layout): InboxSecrets["bridges"] {
  const out = {} as InboxSecrets["bridges"];
  for (const b of BRIDGES) {
    const dir = paths(l).bridge(b);
    const reg = parse(readFileSync(join(dir, "registration.yaml"), "utf8")) as { id: string; as_token: string };
    const cfg = parse(readFileSync(join(dir, "config.yaml"), "utf8")) as { provisioning?: { shared_secret?: string } };
    const secret = cfg.provisioning?.shared_secret;
    if (!secret || secret === "generate") throw new Error(`${b}: provisioning secret was not generated`);
    out[b] = { appserviceId: reg.id, asToken: reg.as_token, provisioningSecret: secret, url: bridgeUrl(l.bridgePorts[b]) };
  }
  return out;
}

/** Once the Matrix server answers: the owner's account and secrets.json (bridge addresses refreshed every start). */
export async function writeSecrets(l: Layout, state: BootState, log: (s: string) => void) {
  const file = paths(l).secrets;
  const bridges = bridgeSecrets(l);
  if (existsSync(file)) {
    const old = JSON.parse(readFileSync(file, "utf8")) as InboxSecrets;
    writePrivate(file, JSON.stringify({ ...old, bridges }, null, 2));
    return;
  }
  log("[boot] creating the owner's Matrix account");
  const owner = await registerOwner(matrixUrl(l), state.registrationToken, state.ownerPassword);
  writePrivate(file, JSON.stringify({ ownerUserId: owner.userId, ownerPassword: state.ownerPassword, ownerAccessToken: owner.accessToken, bridges } satisfies InboxSecrets, null, 2));
}


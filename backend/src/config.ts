// What boot wrote for this inbox (secrets.json) plus the addresses of its Matrix server and bridges.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export type BridgeName = "whatsapp" | "linkedin";

export interface InboxSecrets {
  ownerUserId: string;
  ownerPassword: string;
  ownerAccessToken: string;
  backendSecret?: string;
  bridges: Record<BridgeName, { appserviceId: string; asToken: string; provisioningSecret: string; url: string }>;
}

export interface InboxConfig {
  inboxId: string;
  matrixUrl: string;
  ownerUserId: string;
  accessToken: string;
  serverName: string;
  backendSecret: string | null;
  bridges: Record<BridgeName, { url: string; secret: string }>;
  locksDir: string | null;
}

let cached: InboxConfig | null = null;

export function inboxConfig(): InboxConfig {
  if (cached) return cached;
  const dir = process.env.INBOX_DIR ?? "/inbox";
  const s = JSON.parse(readFileSync(join(dir, "secrets.json"), "utf8")) as InboxSecrets;
  const serverName = s.ownerUserId.split(":").slice(1).join(":");
  cached = {
    inboxId: process.env.INBOX_ID ?? serverName.split(".")[0],
    matrixUrl: process.env.MATRIX_URL ?? "http://tuwunel:6167",
    ownerUserId: s.ownerUserId,
    accessToken: s.ownerAccessToken,
    serverName,
    backendSecret: s.backendSecret ?? null,
    bridges: {
      whatsapp: { url: process.env.WHATSAPP_BRIDGE_URL ?? s.bridges.whatsapp.url, secret: s.bridges.whatsapp.provisioningSecret },
      linkedin: { url: process.env.LINKEDIN_BRIDGE_URL ?? s.bridges.linkedin.url, secret: s.bridges.linkedin.provisioningSecret },
    },
    locksDir: process.env.LOCKS_DIR ?? null,
  };
  return cached;
}

/** For tests. */
export function setInboxConfig(c: InboxConfig | null) {
  cached = c;
}

export function inboxConfigured(): boolean {
  try {
    inboxConfig();
    return true;
  } catch {
    return false;
  }
}

/** Drafts for important chats as they arrive. Off unless IMPRINT_AUTO_DRAFTS=true: drafts come from the reply box's button. */
export function autoDrafts(): boolean {
  return process.env.IMPRINT_AUTO_DRAFTS === "true";
}

/**
 * A demo inbox (IMPRINT_DEMO=true): made-up chats for showing Imprint, no WhatsApp or LinkedIn bridges.
 * Its WhatsApp and LinkedIn replies stay in Imprint (recorded like a dry run), and both apps show as
 * connected. Gmail and Slack work as usual. Never set this on a real inbox.
 */
export function demoInbox(): boolean {
  return process.env.IMPRINT_DEMO === "true";
}

import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertSlackRequest } from "@/db/guards";
import { dataDir } from "@/db/persist";
import { log } from "@/db/store";
import { ingest } from "@/engine/stitcher";
import { plainText } from "@/engine/text";
import { kindOfMime, mediaLabel } from "@/engine/media";
import type { Attachment, Loop, Person, RawSignal, Store } from "@/engine/types";
import { finishPull, openOrClose } from "./pipeline";
import { deliver } from "./outbound";

export const SLACK_USER_SCOPES = ["im:history", "im:read", "mpim:history", "mpim:read", "users:read", "users:read.email", "search:read", "chat:write"];
const SYNC_EVERY_MS = 30_000;
const LOOKBACK_DAYS = 14;
const MAX_DMS = 40;

const base = () => process.env.IMPRINT_SLACK_MOCK ?? "https://slack.com";

export function slackConfigured() {
  return !!process.env.SLACK_CLIENT_ID;
}

/**
 * The desktop app uses Imprint's Slack app: Slack returns to a fixed address on Imprint's relay
 * (SLACK_REDIRECT_URI), which sends the browser on to this computer's inbox. The sign-in happens in the
 * owner's browser (Google refuses to sign in inside an app window), so the callback comes without the
 * window's cookie and is accepted only for a sign-in started here (slackSignInPending).
 */
export const slackViaRelay = () => !!process.env.SLACK_REDIRECT_URI;

/** A sign-in started here, not yet finished, not older than 15 minutes. */
export function slackSignInPending(state: string): boolean {
  const p = g.__slackAuth?.get(state);
  return !!p && Date.now() - p.at < 15 * 60_000;
}

export function slackTokenPath() {
  return join(dataDir(), "slack.json");
}

interface SavedSlack {
  token: string;
  refreshToken?: string;
  exp?: number;
  userId: string;
  teamId: string;
  teamName: string;
  connectedAt: number;
}

function saved(): SavedSlack | null {
  try {
    const s = JSON.parse(readFileSync(slackTokenPath(), "utf8")) as SavedSlack;
    return s.token ? s : null;
  } catch {
    return null;
  }
}

function save(s: SavedSlack) {
  mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
  writeFileSync(slackTokenPath(), JSON.stringify(s), { mode: 0o600 });
  chmodSync(slackTokenPath(), 0o600);
}

type Glob = {
  __slackAuth?: Map<string, { verifier: string; redirectUri: string; at: number }>;
  __slackSync?: { at: number; running?: Promise<void>; error?: string; expired?: boolean };
  __slackUsers?: Map<string, SlackUser>;
};
const g = globalThis as unknown as Glob;

export function slackConnected() {
  return slackConfigured() && !!saved();
}

export function slackStatus() {
  const s = g.__slackSync;
  const login = saved();
  return { configured: slackConfigured(), connected: slackConnected(), email: login ? login.teamName : null, lastSyncAt: s?.at || undefined, error: s?.error, expired: !!s?.expired, viaRelay: slackViaRelay() };
}

/** Slack forgets the grant, then the token is deleted here (like Gmail's Disconnect). */
export async function revokeSlack(store: Store) {
  if (!saved()) return;
  await slackCaller(store)("auth.revoke", {}).catch(() => undefined);
  disconnectSlack();
}

export function disconnectSlack() {
  rmSync(slackTokenPath(), { force: true });
  g.__slackSync = undefined;
  g.__slackUsers = undefined;
}

/** `statePrefix`: "l<port>-" through the relay, so it knows which port of this computer to send the browser back to. */
export function slackAuthUrl(redirectUri: string, statePrefix = ""): string {
  if (!slackConfigured()) throw new Error("Slack sign-in isn't set up yet");
  const state = statePrefix + randomBytes(16).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const pending = (g.__slackAuth ??= new Map());
  for (const [k, v] of pending) if (Date.now() - v.at > 15 * 60_000) pending.delete(k);
  pending.set(state, { verifier, redirectUri, at: Date.now() });
  const q = new URLSearchParams({
    client_id: process.env.SLACK_CLIENT_ID!,
    user_scope: SLACK_USER_SCOPES.join(","),
    redirect_uri: redirectUri,
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  });
  return `${base()}/oauth/v2/authorize?${q}`;
}

type OAuthReply = { ok: boolean; error?: string; team?: { id: string; name: string }; authed_user?: { id: string; access_token?: string; refresh_token?: string; expires_in?: number } };

async function oauthAccess(params: Record<string, string>): Promise<OAuthReply> {
  const res = await fetch(`${base()}/api/oauth.v2.access`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: process.env.SLACK_CLIENT_ID!, ...params }) });
  return (await res.json()) as OAuthReply;
}

export async function finishSlackAuth(code: string, state: string): Promise<string> {
  const pending = g.__slackAuth?.get(state);
  if (!pending) throw new Error("This Slack sign-in expired. Press Connect Slack again.");
  g.__slackAuth!.delete(state);
  const r = await oauthAccess({ code, code_verifier: pending.verifier, redirect_uri: pending.redirectUri });
  const u = r.authed_user;
  if (!r.ok || !u?.access_token || !r.team) throw new Error(`Slack didn't finish the sign-in (${r.error ?? "no user token"})`);
  save({ token: u.access_token, refreshToken: u.refresh_token, exp: u.expires_in ? Date.now() + u.expires_in * 1000 : undefined, userId: u.id, teamId: r.team.id, teamName: r.team.name, connectedAt: Date.now() });
  if (g.__slackSync) g.__slackSync.expired = false;
  return r.team.name;
}

async function token(): Promise<SavedSlack> {
  const s = saved();
  if (!s) throw new Error("Slack isn't connected");
  if (!s.exp || s.exp - Date.now() > 60_000) return s;
  if (!s.refreshToken) return s;
  const r = await oauthAccess({ grant_type: "refresh_token", refresh_token: s.refreshToken });
  const u = r.authed_user;
  const access = u?.access_token ?? (r as unknown as { access_token?: string }).access_token;
  if (!r.ok || !access) {
    (g.__slackSync ??= { at: 0 }).expired = true;
    throw new Error("Slack ended the sign-in. Connect Slack again.");
  }
  const next = { ...s, token: access, refreshToken: u?.refresh_token ?? (r as unknown as { refresh_token?: string }).refresh_token ?? s.refreshToken, exp: u?.expires_in ? Date.now() + u.expires_in * 1000 : s.exp };
  save(next);
  return next;
}

export type SlackCall = <T>(method: string, params: Record<string, string>) => Promise<T>;

export function slackCaller(store: Store): SlackCall {
  return async <T,>(method: string, params: Record<string, string>) => {
    assertSlackRequest(store, method);
    const s = await token();
    const post = method === "chat.postMessage";
    const url = `${base()}/api/${method}${post ? "" : `?${new URLSearchParams(params)}`}`;
    const res = await fetch(url, {
      method: post ? "POST" : "GET",
      headers: { Authorization: `Bearer ${s.token}`, ...(post ? { "Content-Type": "application/json; charset=utf-8" } : {}) },
      body: post ? JSON.stringify(params) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json()) as { ok: boolean; error?: string } & T;
    if (!body.ok) {
      if (body.error === "invalid_auth" || body.error === "token_revoked" || body.error === "token_expired") (g.__slackSync ??= { at: 0 }).expired = true;
      throw new Error(`Slack ${method}: ${body.error}`);
    }
    return body;
  };
}

export interface SlackUser {
  id: string;
  name: string;
  email?: string;
  bot: boolean;
  /** Their profile photo (72 px, on Slack's image server). */
  avatar?: string;
}

interface SlackMessage {
  ts: string;
  user?: string;
  text?: string;
  subtype?: string;
  bot_id?: string;
  files?: { name?: string; title?: string; mimetype?: string; size?: number; original_w?: number; original_h?: number }[];
}

/** Slack's files on a message, named only: reading their content needs the files:read scope. */
function filesOf(m: SlackMessage): Attachment[] {
  return (m.files ?? []).map((f) => ({ kind: kindOfMime(f.mimetype), ...(f.name || f.title ? { name: f.name || f.title } : {}), ...(f.mimetype ? { mime: f.mimetype } : {}), ...(f.size ? { size: f.size } : {}) }));
}

/** A person's message (text, files or both), not a join, bot or channel event. */
const isMessage = (m: SlackMessage) => (!!m.text?.trim() || !!m.files?.length) && !m.bot_id && (!m.subtype || m.subtype === "thread_broadcast" || m.subtype === "file_share");

/** Its text, and its files; a message with files only gets words that name them. */
function contentOf(m: SlackMessage, users: Map<string, SlackUser>): Pick<RawSignal, "text" | "media" | "mediaText"> {
  const media = filesOf(m);
  const text = m.text?.trim() ? slackText(m.text, users) : "";
  if (!media.length) return { text };
  return text.trim() ? { text, media } : { text: mediaLabel(media), media, mediaText: true };
}

export function slackText(text: string, users: Map<string, SlackUser>): string {
  return plainText(
    text
      .replace(/<@([A-Z0-9]+)(\|[^>]+)?>/g, (_, id: string) => `@${users.get(id)?.name ?? "someone"}`)
      .replace(/<#[A-Z0-9]+\|([^>]+)>/g, "#$1")
      .replace(/<!(here|channel|everyone)>/g, "@$1")
      .replace(/<(https?:[^|>]+)\|([^>]+)>/g, "$2")
      .replace(/<(https?:[^>]+)>/g, "$1")
      .replace(/<mailto:[^|>]+\|([^>]+)>/g, "$1")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&"),
  );
}

export function signalsFromDm(me: string, other: SlackUser, messages: SlackMessage[], users: Map<string, SlackUser>, channel: string): RawSignal[] {
  return messages
    .filter((m) => isMessage(m) && (m.user === me || m.user === other.id))
    .map<RawSignal>((m) => ({
      channel: "slack",
      direction: m.user === me ? "outbound" : "inbound",
      externalId: `slack-${channel}-${m.ts}`,
      occurredAt: Math.round(Number(m.ts) * 1000),
      ...contentOf(m, users),
      from: { name: other.name, email: other.email, slack: other.id },
    }))
    .sort((a, b) => a.occurredAt - b.occurredAt);
}

async function userOf(call: SlackCall, id: string): Promise<SlackUser> {
  const cache = (g.__slackUsers ??= new Map());
  const hit = cache.get(id);
  if (hit) return hit;
  const r = await call<{ user: { id: string; is_bot?: boolean; deleted?: boolean; real_name?: string; name: string; profile?: { real_name?: string; display_name?: string; email?: string; image_72?: string } } }>("users.info", { user: id });
  const u = r.user;
  const pic = u.profile?.image_72;
  const user: SlackUser = {
    id: u.id,
    name: u.profile?.real_name || u.real_name || u.profile?.display_name || u.name,
    email: u.profile?.email?.toLowerCase(),
    bot: !!u.is_bot || id === "USLACKBOT" || !!u.deleted,
    ...(pic && isSlackAvatar(pic) ? { avatar: pic } : {}),
  };
  cache.set(id, user);
  return user;
}

export function syncSlack(store: Store, force = false): Promise<void> {
  const s = (g.__slackSync ??= { at: 0 });
  if (s.running) return s.running;
  if (s.expired || (!force && Date.now() - s.at < SYNC_EVERY_MS)) return Promise.resolve();
  s.running = pullSlack(store, slackCaller(store))
    .then(() => {
      s.error = undefined;
    })
    .catch((e: unknown) => {
      s.error = e instanceof Error ? e.message : String(e);
      log(store, "guard_block", `Slack sync failed: ${s.error}`);
    })
    .finally(() => {
      s.at = Date.now();
      s.running = undefined;
    });
  return s.running;
}

/**
 * A group DM (mpim) is one row, like a WhatsApp group: its messages keep their author; it needs the owner
 * only when they are mentioned (see engine/importance.ts groupImportance).
 */
export function signalsFromGroupDm(me: string, groupName: string, messages: SlackMessage[], users: Map<string, SlackUser>, channel: string): RawSignal[] {
  return messages
    .filter((m) => isMessage(m) && m.user && !users.get(m.user)?.bot)
    .map<RawSignal>((m) => {
      const mine = m.user === me;
      const toYou = !mine && new RegExp(`<@${me}(\\|[^>]+)?>`).test(m.text ?? "");
      return {
        channel: "slack",
        direction: mine ? "outbound" : "inbound",
        externalId: `slack-${channel}-${m.ts}`,
        occurredAt: Math.round(Number(m.ts) * 1000),
        ...contentOf(m, users),
        from: { name: groupName, group: `slack-group-${channel}` },
        ...(mine ? {} : { author: users.get(m.user!)?.name, authorId: m.user }),
        ...(toYou ? { toYou } : {}),
      };
    })
    .sort((a, b) => a.occurredAt - b.occurredAt);
}

// Slack lists some conversations it then refuses to read (a Slackbot or app DM, a person from another
// workspace, a closed one): skip those instead of failing the whole sync. Other errors still stop it.
const UNREADABLE = /channel_not_found|not_in_channel|is_archived|access_denied|method_not_supported_for_channel_type/;
async function readable(call: SlackCall, channel: string, oldest: string) {
  try {
    return await call<{ messages: SlackMessage[] }>("conversations.history", { channel, oldest, limit: "30" });
  } catch (e) {
    if (UNREADABLE.test((e as Error).message)) return null;
    throw e;
  }
}

async function pullGroupDms(store: Store, call: SlackCall, me: string, oldest: string, open: { loop: Loop; person: Person }[]): Promise<number> {
  const users = (g.__slackUsers ??= new Map());
  const list = await call<{ channels: { id: string; name?: string; is_archived?: boolean; updated?: number }[] }>("conversations.list", { types: "mpim", limit: "100", exclude_archived: "true" }).catch(() => ({ channels: [] }));
  let read = 0;
  for (const c of list.channels.sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0)).slice(0, MAX_DMS)) {
    const hist = await readable(call, c.id, oldest);
    if (!hist) continue;
    if (!hist.messages.length) continue;
    const members = (await call<{ members?: string[] }>("conversations.members", { channel: c.id }).catch(() => null))?.members ?? [];
    const people = [];
    for (const id of members.filter((u) => u !== me)) people.push(await userOf(call, id).catch(() => null));
    for (const m of hist.messages) if (m.user && !users.has(m.user)) await userOf(call, m.user).catch(() => undefined);
    for (const m of hist.messages) for (const [, id] of (m.text ?? "").matchAll(/<@([A-Z0-9]+)/g)) if (!users.has(id)) await userOf(call, id).catch(() => undefined);
    const names = people.filter((p): p is SlackUser => !!p && !p.bot).map((p) => p.name.split(" ")[0]);
    const groupName = names.length ? names.join(", ") : "Group message";
    const signals = signalsFromGroupDm(me, groupName, hist.messages, users, c.id);
    if (!signals.length) continue;
    read++;
    const key = `slack-group-${c.id}`;
    store.chatRoutes = { ...store.chatRoutes, [key]: c.id };
    for (const sig of signals) ingest(store, sig);
    const person = store.people.find((p) => p.group && p.identifiers.groups?.includes(key));
    if (person && person.displayName !== groupName) person.displayName = groupName;
    openOrClose(store, signals[signals.length - 1], open);
  }
  return read;
}

export async function pullSlack(store: Store, call: SlackCall, me = saved()?.userId ?? "") {
  const since = Date.now() - LOOKBACK_DAYS * 86_400_000;
  const oldest = String(Math.floor(since / 1000));
  const users = (g.__slackUsers ??= new Map());
  const list = await call<{ channels: { id: string; user: string; is_user_deleted?: boolean; updated?: number }[] }>("conversations.list", { types: "im", limit: "200", exclude_archived: "true" });
  const ims = list.channels.filter((c) => !c.is_user_deleted && c.user !== me).sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0)).slice(0, MAX_DMS);
  const open: { loop: Loop; person: Person }[] = [];
  let read = 0;
  for (const im of ims) {
    const hist = await readable(call, im.id, oldest);
    if (!hist) continue;
    if (!hist.messages.length) continue;
    const other = await userOf(call, im.user);
    if (other.bot) continue;
    for (const m of hist.messages) for (const [, id] of (m.text ?? "").matchAll(/<@([A-Z0-9]+)/g)) if (!users.has(id)) await userOf(call, id).catch(() => undefined);
    const signals = signalsFromDm(me, other, hist.messages, users, im.id);
    if (!signals.length) continue;
    read++;
    store.chatRoutes = { ...store.chatRoutes, [`slack:${other.id}`]: im.id };
    for (const sig of signals) ingest(store, sig);
    openOrClose(store, signals[signals.length - 1], open);
  }
  const groups = await pullGroupDms(store, call, me, oldest, open);
  const mentions = await call<{ messages: { matches: (SlackMessage & { channel: { id: string; name: string; is_im?: boolean; is_mpim?: boolean }; permalink?: string })[] } }>("search.messages", { query: `<@${me}> after:${new Date(since).toISOString().slice(0, 10)}`, count: "20", sort: "timestamp" }).catch(() => ({ messages: { matches: [] } }));
  let mentioned = 0;
  for (const m of mentions.messages.matches) {
    if (!m.user || m.user === me || m.channel.is_im || m.channel.is_mpim || m.bot_id) continue;
    const who = await userOf(call, m.user);
    if (who.bot) continue;
    for (const [, id] of (m.text ?? "").matchAll(/<@([A-Z0-9]+)/g)) if (!users.has(id)) await userOf(call, id).catch(() => undefined);
    const sig: RawSignal = { channel: "slack", direction: "inbound", externalId: `slack-${m.channel.id}-${m.ts}`, occurredAt: Math.round(Number(m.ts) * 1000), text: `In #${m.channel.name}: ${slackText(m.text ?? "", users)}`, from: { name: who.name, email: who.email, slack: who.id } };
    if (ingest(store, sig).outcome === "duplicate") continue;
    mentioned++;
    openOrClose(store, sig, open);
  }
  slackAvatars(store, users);
  await finishPull(store, open, `Slack: read ${read} direct messages, ${groups} group messages and ${mentioned} new mentions`);
}

/** Slack's own image servers only: the only addresses GET /api/media?avatar=1 fetches for Slack. */
export function isSlackAvatar(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && (u.hostname === "avatars.slack-edge.com" || u.hostname === "secure.gravatar.com" || u.hostname.endsWith(".slack-edge.com"));
  } catch {
    return false;
  }
}

/** The people's photos: group authors by Slack id, and each DM's person. */
function slackAvatars(store: Store, users: Map<string, SlackUser>) {
  const avatars = (store.avatars ??= {});
  for (const u of users.values()) if (u.avatar) avatars[u.id] = u.avatar;
  for (const p of store.people) {
    if (p.sample || p.group) continue;
    const pic = p.identifiers.slack?.map((id) => users.get(id)?.avatar).find(Boolean);
    // Someone also on WhatsApp or LinkedIn keeps that photo: each app replaces only its own.
    if (pic && !p.avatar?.startsWith("mxc://")) p.avatar = pic;
  }
}

export async function sendSlack(store: Store, to: string, text: string) {
  await deliver(store, { channel: "slack", to, summary: text.slice(0, 60) }, async () => {
    // A person (Slack user id) or a group DM ("slack-group-<channel>").
    const channel = store.chatRoutes?.[`slack:${to}`] ?? store.chatRoutes?.[to] ?? to;
    await slackCaller(store)("chat.postMessage", { channel, text });
  });
}

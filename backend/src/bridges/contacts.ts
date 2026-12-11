// Everyone the owner can write to, not only people with a recent chat: WhatsApp contacts (the bridge's
// contact list) and LinkedIn connections (the bridge's people search). Starting a chat asks the bridge
// for a DM room (create_dm); nothing is sent until the owner presses Send.
import { log } from "@/db/store";
import { normLinkedin, normPhone } from "@/engine/stitcher";
import type { Person, Store } from "@/engine/types";
import { inboxConfig, type BridgeName } from "@/config";
import { knownPeople, mx } from "@/matrix/client";
import { ghostOf } from "@/matrix/rooms";
import { prov } from "./login";
import { savedNameOf } from "./names";

interface BridgeContact {
  id: string;
  name: string;
  identifiers?: string[];
  mxid?: string;
}

export interface ContactHit {
  network: BridgeName;
  id: string;
  name: string;
  /** Phone, the groups they are in, or "LinkedIn search". */
  detail?: string;
  /** Already a chat in the inbox: open it instead of starting one. */
  personId?: string;
}

const CACHE_MS = 10 * 60_000;
let waCache: { at: number; list: BridgeContact[] } | null = null;

/** The keys the engine knows a bridged person by (see matrix/rooms.ts contactOf). */
export function keysOf(network: BridgeName, c: Pick<BridgeContact, "id" | "identifiers" | "mxid">): string[] {
  const keys = new Set<string>();
  for (const i of c.identifiers ?? []) if (i.startsWith("tel:")) keys.add(normPhone(i.slice(4)));
  const remote = c.mxid ? ghostOf(c.mxid, inboxConfig().serverName)?.remoteId : c.id;
  if (remote) {
    if (network === "linkedin") keys.add(normLinkedin(remote));
    else if (/^\d{6,}$/.test(remote)) keys.add(normPhone(remote));
    else keys.add(`whatsapp-${remote}`);
  }
  return [...keys];
}

function personFor(store: Store, network: BridgeName, keys: string[], name: string): Person | undefined {
  const byKey = store.people.find((p) => !p.group && [...p.identifiers.phones, ...p.identifiers.linkedin, ...(p.identifiers.whatsapp ?? [])].some((k) => keys.includes(k)));
  if (byKey) return byKey;
  const n = name.trim().toLowerCase();
  return n ? store.people.find((p) => !p.group && p.displayName.toLowerCase() === n && store.signals.some((s) => s.personId === p.id && s.channel === network)) : undefined;
}

async function whatsappContacts(store: Store): Promise<BridgeContact[]> {
  if (waCache && Date.now() - waCache.at < CACHE_MS) return waCache.list;
  const r = await prov<{ contacts: BridgeContact[] }>(store, "whatsapp", "GET", "/_matrix/provision/v3/contacts");
  waCache = { at: Date.now(), list: r.contacts ?? [] };
  return waCache.list;
}

const clean = (name: string) => name.replace(/\s*\((WA|WhatsApp|LinkedIn)\)$/, "").trim();
const LINKEDIN_MAX = 8;

/**
 * WhatsApp: the bridge's contact list plus everyone in the inbox's WhatsApp chats and groups (most
 * people the owner knows only appear in groups). LinkedIn: LinkedIn's own people search, which covers all
 * of LinkedIn, so namesakes appear; it comes after WhatsApp and is capped.
 */
export async function searchContacts(store: Store, query: string, limit = 20): Promise<ContactHit[]> {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  const server = inboxConfig().serverName;
  const hits: ContactHit[] = [];
  const seen = new Set<string>();
  const add = (network: BridgeName, c: BridgeContact, detail?: string) => {
    const keys = keysOf(network, c);
    if (keys.some((k) => seen.has(k))) return;
    keys.forEach((k) => seen.add(k));
    const shown = clean(c.name);
    const name = (network === "whatsapp" ? savedNameOf(keys) : undefined) || shown || c.id;
    hits.push({ network, id: c.id, name, detail, personId: personFor(store, network, keys, name)?.id });
  };
  const [wa, li] = await Promise.allSettled([
    whatsappContacts(store),
    prov<{ results: BridgeContact[] }>(store, "linkedin", "POST", "/_matrix/provision/v3/search_users", { query: query.trim() }),
  ]);
  if (wa.status === "fulfilled")
    for (const c of wa.value) if (`${c.name} ${savedNameOf(keysOf("whatsapp", c)) ?? ""} ${(c.identifiers ?? []).join(" ")}`.toLowerCase().includes(q)) add("whatsapp", c, c.identifiers?.find((i) => i.startsWith("tel:"))?.slice(4));
  for (const [mxid, p] of knownPeople()) {
    const g = ghostOf(mxid, server);
    if (!g || g.bridge !== "whatsapp" || !p.name.toLowerCase().includes(q)) continue;
    add("whatsapp", { id: g.remoteId, name: p.name, mxid }, p.groups.length ? `in ${p.groups.slice(0, 2).join(", ")}${p.groups.length > 2 ? "…" : ""}` : undefined);
  }
  // A phone number nobody in the inbox has: WhatsApp can open a chat with any number.
  const digits = query.replace(/[^\d+]/g, "");
  if (/^\+?\d{8,15}$/.test(digits) && /^[\d\s+().-]+$/.test(query.trim())) add("whatsapp", { id: digits.replace(/^\+/, ""), name: normPhone(digits), identifiers: [`tel:${normPhone(digits)}`] }, "New chat with this number");
  if (li.status === "fulfilled") {
    let n = 0;
    for (const c of li.value.results ?? []) {
      if (n++ >= LINKEDIN_MAX) break;
      add("linkedin", c, "LinkedIn search");
    }
  }
  return hits.slice(0, limit);
}

/** Open (or find) the DM with a contact; returns the person to show. Sends nothing. */
export async function startChat(store: Store, network: BridgeName, id: string, name: string): Promise<Person> {
  const r = await prov<{ id?: string; name?: string; mxid?: string; dm_room_mxid?: string; room_id?: string; identifiers?: string[] }>(store, network, "POST", `/_matrix/provision/v3/create_dm/${encodeURIComponent(id)}`, {}, 60_000);
  const roomId = r.dm_room_mxid ?? r.room_id;
  if (!roomId) throw new Error(`${network === "whatsapp" ? "WhatsApp" : "LinkedIn"} didn't open a chat with ${name}`);
  await mx(store, "POST", `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/join`, {}).catch(() => undefined);
  const keys = keysOf(network, { id: r.id ?? id, identifiers: r.identifiers, mxid: r.mxid });
  store.chatRoutes ??= {};
  // The bridge may hand back an existing chat (WhatsApp maps a number to its hidden-number chat).
  const routed = Object.entries(store.chatRoutes).find(([, v]) => v === `matrix:${roomId}`)?.[0];
  let person = personFor(store, network, routed ? [...keys, routed] : keys, r.name ?? name);
  if (!person) {
    person = {
      id: `per_${roomId.replace(/[^A-Za-z0-9]/g, "").slice(0, 16)}`,
      displayName: r.name || name,
      scope: network === "linkedin" ? "work" : "personal",
      crmRecordId: null,
      identifiers: { emails: [], phones: [], linkedin: [], names: [(r.name || name).toLowerCase()], whatsapp: [] },
      vipScore: 0.5,
      hue: Math.floor(Math.random() * 360),
    };
    store.people.push(person);
  }
  for (const k of keys) {
    const list = k.startsWith("+") ? person.identifiers.phones : k.startsWith("whatsapp-") ? (person.identifiers.whatsapp ??= []) : person.identifiers.linkedin;
    if (!list.includes(k)) list.push(k);
    store.chatRoutes[k] = `matrix:${roomId}`;
  }
  log(store, "ingest", `Opened a ${network === "whatsapp" ? "WhatsApp" : "LinkedIn"} chat with ${person.displayName}`);
  return person;
}

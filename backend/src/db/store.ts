import type { DebugKind, ShadowPattern, Store } from "@/engine/types";

export function emptyStore(): Store {
  return {
    clockOffsetMs: 0,
    onboarded: false,
    owner: { name: "", email: "", company: "", profileMd: "" },
    people: [],
    loops: [],
    signals: [],
    artifacts: [],
    precedents: [],
    lenses: [],
    neverRules: [],
    shadowPatterns: [],
    shadowPredictions: [],
    examples: [],
    receipts: [],
    accounts: [],
    crm: {},
    outbox: [],
    debug: [],
    simulationsRun: [],
  };
}

const g = globalThis as unknown as { __imprintStore?: Store };

export function ensureLivePatterns(store: Store) {
  for (const scope of ["work", "personal"] as const)
    if (!store.shadowPatterns.some((p) => p.patternKey === "chat_reply" && p.scope === scope && !p.sample)) {
      const p: ShadowPattern = {
        id: id("pat"),
        scope,
        patternKey: "chat_reply",
        label: "chat replies",
        reversible: false,
        consecutiveMatches: 0,
        graduatedZeroTouch: false,
        userExplicitlyEnabledOutward: false,
        offerPending: false,
      };
      store.shadowPatterns.push(p);
    }
}

export function liveStore(): Store {
  const store = emptyStore();
  store.onboarded = true;
  store.owner = { name: process.env.IMPRINT_OWNER_NAME ?? "", email: process.env.IMPRINT_OWNER_EMAIL ?? "", company: "", profileMd: "" };
  store.followups = [];
  ensureLivePatterns(store);
  return store;
}

export function goLive(): Store {
  const cur = db();
  if (cur.chatRoutes) return cur;
  const next: Store = { ...liveStore(), chatRoutes: {} };
  if (!cur.onboarded) {
    next.onboarded = false;
    next.owner = { ...next.owner, ...cur.owner, name: cur.owner.name || next.owner.name };
  }
  replaceStore(next);
  return next;
}

const loader = globalThis as unknown as { __imprintLoad?: () => Store | null };

export function setStoreLoader(load: () => Store | null) {
  loader.__imprintLoad = load;
}

export function db(): Store {
  if (!g.__imprintStore) {
    const saved = loader.__imprintLoad?.() ?? null;
    if (saved) ensureLivePatterns(saved);
    g.__imprintStore = saved ?? emptyStore();
  }
  return g.__imprintStore;
}

export function replaceStore(next: Store) {
  g.__imprintStore = next;
}

export function now(store: Store): number {
  return Date.now() + store.clockOffsetMs;
}

let counter = 0;
export function id(prefix: string): string {
  counter += 1;
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function log(store: Store, kind: DebugKind, text: string) {
  store.debug.unshift({ at: now(store), kind, text });
  if (store.debug.length > 500) store.debug.length = 500;
}

const PORTS = [4173, 4672];
const TIMEOUT_MS = 6000;

const g = globalThis as unknown as { __imprintDaemon?: { url: string | null; at: number } };

async function getJson(url: string, init?: RequestInit, timeout = TIMEOUT_MS): Promise<unknown> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeout), cache: "no-store" }).catch(() => null);
  if (!res?.ok) return null;
  return res.json().catch(() => null);
}

export function daemonKnown(): boolean | null {
  const c = g.__imprintDaemon;
  return c ? !!c.url : null;
}

export async function daemonUrl(): Promise<string | null> {
  const cached = g.__imprintDaemon;
  if (cached && Date.now() - cached.at < 60_000) return cached.url;
  const candidates = process.env.AINBOX_IMPRINT_DAEMON_URL ? [process.env.AINBOX_IMPRINT_DAEMON_URL.replace(/\/$/, "")] : PORTS.map((p) => `http://127.0.0.1:${p}`);
  let url: string | null = null;
  if (process.env.AINBOX_IMPRINT_DAEMON !== "off")
    for (const c of candidates) {
      const h = (await getJson(`${c}/health`, undefined, 1500)) as { runtime?: string; status?: string } | null;
      if (h?.status === "ok") {
        url = c;
        break;
      }
    }
  g.__imprintDaemon = { url, at: Date.now() };
  return url;
}

export interface WritingContext {
  summary: string;
  rules: string[];
  examples: number;
  examplesToRecipient: number;
  fixes: number;
  text: string;
}

export async function writingContext(request: string, recipient: string): Promise<WritingContext | null> {
  const base = await daemonUrl();
  if (!base) return null;
  const q = new URLSearchParams({ request, recipient, max_chars: "3500" });
  const v = (await getJson(`${base}/api/writing/context?${q}`)) as
    | { available?: boolean; summary?: string; rules?: { rule?: string }[]; examples?: { matched?: string[] }[]; fixes?: unknown[]; text?: string }
    | null;
  if (!v?.available || !v.text) return null;
  return {
    summary: v.summary ?? "",
    rules: (v.rules ?? []).map((r) => r.rule ?? "").filter(Boolean),
    examples: v.examples?.length ?? 0,
    examplesToRecipient: (v.examples ?? []).filter((e) => e.matched?.includes("recipient")).length,
    fixes: v.fixes?.length ?? 0,
    text: v.text,
  };
}

export interface Fact {
  claim: string;
  subject: string;
}

export function factsAbout(facts: Fact[], name: string): Fact[] {
  const tokens = name
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter((t) => t.length > 2);
  if (!tokens.length) return [];
  const full = tokens.join(" ");
  return facts.filter((f) => {
    const subject = f.subject.toLowerCase();
    if (tokens.length > 1) return subject.includes(full) || f.claim.toLowerCase().includes(full);
    return subject.split(/[^\p{L}]+/u).includes(tokens[0]);
  });
}

export async function recall(name: string): Promise<Fact[]> {
  const base = await daemonUrl();
  if (!base) return [];
  const v = (await getJson(`${base}/api/facts/search?${new URLSearchParams({ q: name })}`)) as { facts?: { claim?: string; subject?: string }[] } | null;
  const facts = (v?.facts ?? []).map((f) => ({ claim: (f.claim ?? "").trim(), subject: (f.subject ?? "").trim() })).filter((f) => f.claim);
  return factsAbout(facts, name).slice(0, 4);
}

export async function addRule(statement: string, context: string): Promise<boolean> {
  const base = await daemonUrl();
  if (!base) return false;
  const v = (await getJson(`${base}/api/rules`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ input: statement, context }) })) as {
    recorded?: boolean;
  } | null;
  return !!v?.recorded;
}

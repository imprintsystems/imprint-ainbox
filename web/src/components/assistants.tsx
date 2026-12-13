// Claude Code and Codex on the machine running the inbox: the owner's own subscription sorts and drafts,
// with no key to paste. The backend looks for them and asks each whether it is signed in
// (GET /api/settings/assistants); choosing one sets both drafts and sorting to it, then tries it once.
import { useCallback, useEffect, useState } from "react";

export type Assistant = "claude" | "codex";

export interface AssistantStatus {
  found: boolean;
  signedIn: boolean | null;
  path?: string;
  version?: string;
  /** Found, but it doesn't start (in the program's words). */
  problem?: string;
}

export const ASSISTANTS: Record<Assistant, { name: string; plan: string; kind: string; signIn: string; install: string }> = {
  claude: { name: "Claude", plan: "your Claude subscription, through Claude Code", kind: "claude-cli", signIn: "claude", install: "Install Claude Code (claude.com/claude-code) and sign in" },
  codex: { name: "Codex", plan: "your ChatGPT plan, through Codex", kind: "codex-cli", signIn: "codex login", install: "Install Codex (the ChatGPT app, or npm i -g @openai/codex) and sign in" },
};

/** Where the inbox runs, as the owner thinks of it: the desktop app's own inbox, or their server. */
const where = () => (["127.0.0.1", "localhost"].includes(window.location.hostname) ? "on this computer" : "on your inbox's server");

/** A model server answering next to the inbox (Ollama, LM Studio), with its models. */
export interface NearbyServer {
  name: string;
  url: string;
  models: string[];
}

export function useAssistants() {
  const [status, setStatus] = useState<(Record<Assistant, AssistantStatus> & { servers: NearbyServer[] }) | null>(null);
  const refresh = useCallback(async () => {
    setStatus(null);
    const r = await fetch("/api/settings/assistants", { cache: "no-store" }).catch(() => null);
    const none = { found: false, signedIn: null };
    const out = r?.ok ? ((await r.json()) as Partial<Record<Assistant, AssistantStatus> & { servers: NearbyServer[] }>) : {};
    setStatus({ claude: out.claude ?? none, codex: out.codex ?? none, servers: out.servers ?? [] });
  }, []);
  useEffect(() => void refresh(), [refresh]);
  return { status, refresh };
}

export const usable = (s: AssistantStatus | undefined) => !!s?.found && !s.problem && s.signedIn !== false;

export function statusLine(a: Assistant, s: AssistantStatus | undefined): string {
  if (!s) return `Looking ${where()}…`;
  const v = s.version ? ` ${s.version}` : "";
  if (!s.found) return `Not found ${where()}. ${ASSISTANTS[a].install}.`;
  if (s.problem) return `Found ${s.path ?? where()}, but it doesn't start: ${s.problem}. ${ASSISTANTS[a].install}.`;
  if (s.signedIn === false) return `Installed, not signed in. In Terminal, run “${ASSISTANTS[a].signIn}”, sign in, then check again.`;
  return s.signedIn ? `Found ${where()}, signed in (${a === "claude" ? "Claude Code" : "Codex"}${v}).` : `Found ${where()}${v ? ` (${v.trim()})` : ""}.`;
}

/** Drafts and sorting both to this assistant, then one small question to make sure it answers. */
export async function chooseAssistant(a: Assistant): Promise<string | null> {
  for (const task of ["drafts", "sorting"]) {
    const r = await fetch("/api/settings/providers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ task, choice: { kind: ASSISTANTS[a].kind } }) });
    if (!r.ok) return ((await r.json().catch(() => ({}))) as { error?: string }).error ?? "Couldn't save";
  }
  const r = await fetch("/api/settings/test", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ task: "sorting" }) });
  const out = (await r.json().catch(() => ({}))) as { ok?: boolean; detail?: string };
  return out.ok ? null : `${ASSISTANTS[a].name} didn't answer: ${out.detail ?? "no answer"}`;
}

/** Drafts and sorting back to how the inbox is set up (its environment). */
export async function backToSetup(): Promise<string | null> {
  for (const task of ["drafts", "sorting"]) {
    const r = await fetch("/api/settings/providers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ task, choice: null }) });
    if (!r.ok) return "Couldn't save";
  }
  return null;
}

const post = (url: string, body: unknown) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Drafts and sorting both to the owner's own model server, then one small question. */
export async function chooseServer(server: { url: string; model: string; apiKey?: string }): Promise<string | null> {
  const choice = { kind: "openai", url: server.url.trim(), model: server.model.trim(), ...(server.apiKey?.trim() ? { apiKey: server.apiKey.trim() } : {}) };
  for (const task of ["drafts", "sorting"]) {
    const r = await post("/api/settings/providers", { task, choice });
    if (!r.ok) return ((await r.json().catch(() => ({}))) as { error?: string }).error ?? "Couldn't save";
  }
  const out = (await (await post("/api/settings/test", { task: "sorting" })).json().catch(() => ({}))) as { ok?: boolean; detail?: string };
  return out.ok ? null : `Your model server didn't answer: ${out.detail ?? "no answer"}`;
}

const field = "w-full rounded-lg bg-ground px-3 py-2 text-[14px] text-ink outline-none ring-1 ring-line focus:ring-ink";

/**
 * Any server with an OpenAI-style API: an address, a model (picked from the server's list once it
 * answers) and a key if it needs one. A server found next to the inbox fills itself in.
 */
export function ServerFields({ value, onChange, nearby }: { value: { url: string; model: string; apiKey: string }; onChange: (v: { url: string; model: string; apiKey: string }) => void; nearby: NearbyServer[] }) {
  const [models, setModels] = useState<string[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const set = (patch: Partial<typeof value>) => onChange({ ...value, ...patch });
  useEffect(() => {
    if (value.url || !nearby[0]) return;
    onChange({ ...value, url: nearby[0].url, model: value.model || nearby[0].models[0] || "" });
    setModels(nearby[0].models);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nearby]);
  const look = async () => {
    setNote("Asking the server for its models…");
    const r = await post("/api/settings/models", { url: value.url, apiKey: value.apiKey });
    const out = (await r.json().catch(() => ({}))) as { models?: string[]; error?: string };
    if (!out.models) return setNote(out.error ?? "No answer"), setModels(null);
    setModels(out.models);
    setNote(out.models.length ? null : "The server answered but lists no models: type the model's name.");
    if (out.models.length && !out.models.includes(value.model)) set({ model: out.models[0] });
  };
  return (
    <div className="mt-3 grid gap-2" onClick={(e) => e.stopPropagation()} data-server-fields>
      {nearby.length > 0 && <p className="text-[12px] text-good">Found {nearby.map((s) => s.name).join(" and ")} running next to your inbox.</p>}
      <input value={value.url} onChange={(e) => (set({ url: e.target.value }), setModels(null))} onBlur={() => value.url && void look()} placeholder="Address, e.g. http://127.0.0.1:11434 or https://api.example.com/v1" className={field} data-field="url" />
      {models?.length ? (
        <select value={value.model} onChange={(e) => set({ model: e.target.value })} className={field} data-field="model">
          {models.map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
      ) : (
        <input value={value.model} onChange={(e) => set({ model: e.target.value })} placeholder="Model, e.g. qwen3:8b" className={field} data-field="model" />
      )}
      <input value={value.apiKey} onChange={(e) => set({ apiKey: e.target.value })} onBlur={() => value.url && value.apiKey && void look()} type="password" autoComplete="off" placeholder="API key, only if the server needs one" className={field} data-field="apiKey" />
      {note && <p className="text-[12px] text-muted">{note}</p>}
    </div>
  );
}

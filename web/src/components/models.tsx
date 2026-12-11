// Memory → Models: who writes drafts, who sorts, who computes embeddings for learned labels.
// One choice per task; keys are sent once and never shown again.
import { useCallback, useEffect, useState } from "react";

type Task = "drafts" | "sorting" | "embeddings";
type Field = "url" | "apiKey" | "model" | "bin";

interface Current {
  kind: string;
  from: "app" | "environment";
  url?: string;
  model?: string;
  bin?: string;
  apiKeySet?: boolean;
}

interface Option {
  kind: string;
  name: string;
  fields: Field[];
  /** Where the messages go with this choice. */
  where: string;
  placeholder?: Partial<Record<Field, string>>;
}

const SERVER: Option = {
  kind: "openai",
  name: "A model server (Ollama, llama.cpp, vLLM...)",
  fields: ["url", "model", "apiKey"],
  where: "Your messages go to the server at this address, nowhere else.",
  placeholder: { url: "http://192.168.1.20:11434", model: "qwen3:27b" },
};

const TASKS: { task: Task; title: string; what: string; options: Option[] }[] = [
  {
    task: "drafts",
    title: "Drafts",
    what: "Writes your replies, notices promises and learns your rules from your edits.",
    options: [
      { kind: "off", name: "Off", fields: [], where: "No drafts. Nothing leaves this inbox." },
      SERVER,
      { kind: "anthropic", name: "Anthropic API (your key)", fields: ["apiKey", "model"], where: "Your messages go to Anthropic.", placeholder: { model: "claude-sonnet-4-5" } },
      { kind: "claude-cli", name: "Claude Code on this machine (your subscription)", fields: ["model", "bin"], where: "Your messages go to Anthropic, through the Claude Code login on the machine running this inbox.", placeholder: { model: "sonnet", bin: "~/.local/bin/claude" } },
      { kind: "codex-cli", name: "Codex on this machine (your ChatGPT plan)", fields: ["model", "bin"], where: "Your messages go to OpenAI, through the Codex login on the machine running this inbox.", placeholder: { bin: "codex" } },
    ],
  },
  {
    task: "sorting",
    title: "Sorting",
    what: "Decides what each conversation needs: a reply, a promise kept, or nothing.",
    options: [
      { kind: "off", name: "Simple rules (no model)", fields: [], where: "Nothing leaves this inbox." },
      SERVER,
      { kind: "typesafe", name: "TypeSafe (your key)", fields: ["apiKey"], where: "Your messages go to TypeSafe." },
    ],
  },
  {
    task: "embeddings",
    title: "Embeddings",
    what: "Turns each email into numbers so Imprint can learn your Gmail labels.",
    options: [
      { kind: "off", name: "Off (no learned labels)", fields: [], where: "No learned labels." },
      { kind: "tei", name: "text-embeddings-inference", fields: ["url"], where: "Your emails go to the server at this address, nowhere else.", placeholder: { url: "http://192.168.1.20:8090" } },
      { ...SERVER, kind: "openai", name: "An OpenAI-style server (Ollama, vLLM...)", placeholder: { url: "http://192.168.1.20:11434", model: "nomic-embed-text" } },
    ],
  },
];

const LABEL: Record<Field, string> = { url: "Address", apiKey: "API key", model: "Model", bin: "Program (leave empty for the usual place)" };
const input = "w-full rounded-lg border border-line bg-sunk px-2.5 py-1.5 text-[13px] text-ink outline-none focus:border-ink";

export function Models() {
  const [current, setCurrent] = useState<Record<Task, Current> | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await fetch("/api/settings/providers", { cache: "no-store" });
    if (r.ok) setCurrent(((await r.json()) as { providers: Record<Task, Current> }).providers);
    else setError("Couldn't read the model settings");
  }, []);
  useEffect(() => void load(), [load]);

  if (!current) return <p className="px-1 text-[14px] text-muted">{error ?? "Loading…"}</p>;
  return (
    <div data-models>
      {TASKS.map((t) => (
        <TaskBox key={t.task} {...t} current={current[t.task]} onSaved={(p) => setCurrent(p)} />
      ))}
    </div>
  );
}

function TaskBox({ task, title, what, options, current, onSaved }: (typeof TASKS)[number] & { current: Current; onSaved: (p: Record<Task, Current>) => void }) {
  const [kind, setKind] = useState(current.kind);
  const [values, setValues] = useState<Partial<Record<Field, string>>>({ url: current.url ?? "", model: current.model ?? "", bin: current.bin ?? "" });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const option = options.find((o) => o.kind === kind) ?? { kind, name: kind, fields: [], where: "" };
  const keyKept = current.kind === kind && current.apiKeySet;

  const call = async (url: string, body: unknown) => {
    setBusy(true);
    setNote(null);
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = (await r.json().catch(() => ({}))) as { error?: string; providers?: Record<Task, Current>; ok?: boolean; detail?: string };
    setBusy(false);
    return { ok: r.ok, data };
  };

  const save = async () => {
    const choice: Record<string, string> = { kind };
    for (const f of option.fields) if (values[f]?.trim()) choice[f] = values[f]!.trim();
    const { ok, data } = await call("/api/settings/providers", { task, choice });
    if (!ok || !data.providers) return setNote({ ok: false, text: data.error ?? "Couldn't save" });
    setValues((v) => ({ ...v, apiKey: "" }));
    onSaved(data.providers);
    setNote({ ok: true, text: "Saved" });
  };
  const test = async () => {
    const { data } = await call("/api/settings/test", { task });
    setNote({ ok: !!data.ok, text: data.detail ?? data.error ?? "No answer" });
  };
  const useDefault = async () => {
    const { ok, data } = await call("/api/settings/providers", { task, choice: null });
    if (ok && data.providers) {
      onSaved(data.providers);
      const c = data.providers[task];
      setKind(c.kind);
      setValues({ url: c.url ?? "", model: c.model ?? "", bin: c.bin ?? "" });
      setNote({ ok: true, text: "Back to the server's settings" });
    }
  };

  const changed = kind !== current.kind || option.fields.some((f) => (f === "apiKey" ? !!values.apiKey : (values[f] ?? "") !== (current[f as "url" | "model" | "bin"] ?? "")));

  return (
    <section className="mb-6" data-task={task}>
      <h3 className="mb-1 px-1 text-[13px] font-medium text-muted">{title}</h3>
      <p className="mb-2 px-1 text-[12px] text-faint">{what}</p>
      <div className="space-y-2.5 rounded-2xl border border-line bg-surface px-4 py-3">
        <select value={kind} onChange={(e) => setKind(e.target.value)} className={input} data-kind>
          {options.map((o) => (
            <option key={o.kind} value={o.kind}>
              {o.name}
            </option>
          ))}
        </select>
        {option.fields.map((f) => (
          <label key={f} className="block">
            <span className="mb-0.5 block text-[12px] text-muted">{LABEL[f]}</span>
            <input
              value={values[f] ?? ""}
              onChange={(e) => setValues((v) => ({ ...v, [f]: e.target.value }))}
              type={f === "apiKey" ? "password" : "text"}
              autoComplete="off"
              placeholder={f === "apiKey" ? (keyKept ? "Saved. Leave empty to keep it" : task === "drafts" || task === "sorting" ? "" : "Only if the server needs one") : (option.placeholder?.[f] ?? "")}
              className={input}
              data-field={f}
            />
          </label>
        ))}
        <p className="text-[12px] text-muted">{option.where}</p>
        <div className="flex flex-wrap items-center gap-3">
          <button onClick={() => void save()} disabled={busy || !changed} className="rounded-full bg-ink px-3.5 py-1.5 text-[13px] font-medium text-ground disabled:opacity-40" data-save>
            Save
          </button>
          <button onClick={() => void test()} disabled={busy || changed} className="text-[13px] text-muted hover:text-ink disabled:opacity-40" data-test title={changed ? "Save first" : undefined}>
            Test
          </button>
          {current.from === "app" && (
            <button onClick={() => void useDefault()} disabled={busy} className="text-[12px] text-faint hover:text-ink">
              Use the server's settings
            </button>
          )}
          {busy && <span className="text-[12px] text-faint">…</span>}
        </div>
        {note && <p className={`text-[12px] ${note.ok ? "text-good" : "text-warn"}`} data-note>{note.text}</p>}
        {current.from === "environment" && <p className="text-[11px] text-faint">Set by the server's environment until you save a choice here.</p>}
      </div>
    </section>
  );
}

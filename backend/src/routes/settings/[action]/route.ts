import { forgetVectors } from "@/db/labels-db";
import { log, db } from "@/db/store";
import { assistantProblem, complete } from "@/integrations/claude";
import { resortOpen } from "@/integrations/pipeline";
import { askFor, typesafeMode } from "@/engine/judgments";
import { assistantStatus } from "@/integrations/assistants";
import { listModels, nearbyServers } from "@/integrations/llm";
import { embed } from "@/labels/embed";
import { cleanChoice, embeddingsIdentity, providers, providersView, saveChoice, TASKS, type Providers, type Task } from "@/settings/providers";

// Memory → Models: who does drafts, sorting and embeddings.
//   GET  /api/settings/providers           the choices (keys never come back, only whether one is set)
//   POST /api/settings/providers { task, choice }   save one task's choice; choice null = back to the environment's
//   POST /api/settings/test { task }       try the current choice once with a tiny request
//   GET  /api/settings/assistants          Claude Code and Codex on the machine running this inbox: found, signed in;
//                                          and model servers answering next to it (Ollama, LM Studio)
//   POST /api/settings/models { url, apiKey? }   the models a server offers
export async function GET(_req: Request, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  if (action === "assistants") {
    const [claude, codex, servers] = await Promise.all([assistantStatus("claude"), assistantStatus("codex"), nearbyServers()]);
    return Response.json({ claude, codex, servers });
  }
  if (action !== "providers") return Response.json({ error: `Unknown action ${action}` }, { status: 404 });
  return Response.json({ providers: providersView() });
}

export async function POST(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { task?: string; choice?: unknown; url?: unknown; apiKey?: unknown };
  if (action === "models") {
    const url = typeof body.url === "string" ? body.url.trim().replace(/\/+$/, "") : "";
    if (!/^https?:\/\/[^\s]+$/.test(url)) return Response.json({ error: "The address must start with http:// or https://" }, { status: 400 });
    const models = await listModels({ url, apiKey: typeof body.apiKey === "string" && body.apiKey.trim() ? body.apiKey.trim() : undefined });
    return models ? Response.json({ models }) : Response.json({ error: "No answer from this address: is the server running, and is the key right?" }, { status: 502 });
  }
  const task = body.task as Task;
  if (!TASKS.includes(task)) return Response.json({ error: "Name the task: drafts, sorting or embeddings" }, { status: 400 });
  if (action === "providers") return save(task, body.choice);
  if (action === "test") return Response.json(await tryChoice(task));
  return Response.json({ error: `Unknown action ${action}` }, { status: 404 });
}

function save(task: Task, raw: unknown) {
  const before = providers();
  let choice: Providers[Task] | null = null;
  if (raw !== null) {
    const r = cleanChoice(task, raw, before[task]);
    if ("error" in r) return Response.json({ error: r.error }, { status: 400 });
    choice = r.choice;
  }
  saveChoice(task, choice);
  const after = providers();
  if (task === "embeddings" && embeddingsIdentity(before.embeddings) !== embeddingsIdentity(after.embeddings)) {
    try {
      forgetVectors();
    } catch {
      /* no Gmail tables yet */
    }
    log(db(), "settings", "Embedding model changed: learned labels are trained again");
  }
  if (task === "sorting" && before.sorting.kind !== after.sorting.kind) void resortOpen(db()).catch((e: Error) => log(db(), "guard_block", `Sorting failed: ${e.message}`));
  return Response.json({ providers: providersView() });
}

/** One small request to the chosen provider, to tell the owner straight away whether it works. */
async function tryChoice(task: Task): Promise<{ ok: boolean; detail: string }> {
  const p = providers();
  const started = Date.now();
  const took = () => `${((Date.now() - started) / 1000).toFixed(1)} s`;
  try {
    if (task === "drafts") {
      if (p.drafts.kind === "off") return { ok: false, detail: "Drafts are off" };
      const text = await complete("You answer in at most three words.", "Say hello.", 30);
      const cli = p.drafts.kind === "claude-cli" || p.drafts.kind === "codex-cli";
      return text ? { ok: true, detail: `Answered in ${took()}: “${text.slice(0, 60)}”` } : { ok: false, detail: cli && assistantProblem() ? `No answer: ${assistantProblem()}` : "No answer: check the address, key, model or login" };
    }
    if (task === "sorting") {
      const ask = askFor(typesafeMode(p.sorting));
      if (!ask) return { ok: false, detail: "Sorting is off: simple rules sort your conversations" };
      const a = await ask({ model: "jev-latest", state: { owner: { name: "Owner" }, messages: [{ from: "Ana", text: "Can you send me the contract by Friday?" }] }, questions: { asks: { type: "noul", instructions: "Does the message ask the owner for something?" } } });
      return a.asks ? { ok: true, detail: `Answered in ${took()}` } : { ok: false, detail: "The answer had nothing in it" };
    }
    if (p.embeddings.kind === "off") return { ok: false, detail: "Embeddings are off: learned labels are off" };
    const [v] = await embed(["query: hello"]);
    return v?.length ? { ok: true, detail: `${v.length} numbers per message, in ${took()}` } : { ok: false, detail: "No vector came back" };
  } catch (e) {
    return { ok: false, detail: (e as Error).message.slice(0, 200) };
  }
}

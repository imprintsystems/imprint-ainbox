// Embeddings for learned labels, from the owner's choice in the app (settings/providers.ts) or
// EMBEDDINGS_URL: text-embeddings-inference's /embed (e.g. multilingual-e5-small), or any OpenAI-style
// /v1/embeddings (Ollama, vLLM...). Off: labelling is off.
import type { StoredMessage } from "@/db/gmail-db";
import { v1 } from "@/integrations/llm";
import { embeddingsChoice, type EmbeddingsChoice } from "@/settings/providers";

export const embeddingsOn = () => embeddingsChoice().kind !== "off";
const BATCH = 32;

/** What is embedded for one mail: sender, subject and the first 1,000 characters. */
export function mailText(m: Pick<StoredMessage, "from" | "fromName" | "subject" | "text" | "snippet">): string {
  // e5 models expect "query: " for texts compared with each other (classification).
  return `query: ${m.fromName ? `${m.fromName} ` : ""}<${m.from}>\n${m.subject}\n${(m.text || m.snippet).slice(0, 1000)}`;
}

export async function embed(texts: string[], c: EmbeddingsChoice = embeddingsChoice()): Promise<number[][]> {
  if (c.kind === "off") throw new Error("No embeddings model is set up");
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    const part = texts.slice(i, i + BATCH);
    const res =
      c.kind === "tei"
        ? await fetch(`${c.url.replace(/\/+$/, "")}/embed`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ inputs: part, normalize: true, truncate: true }),
            signal: AbortSignal.timeout(60_000),
          })
        : await fetch(v1(c.url, "embeddings"), {
            method: "POST",
            headers: { "Content-Type": "application/json", ...(c.apiKey ? { Authorization: `Bearer ${c.apiKey}` } : {}) },
            body: JSON.stringify({ model: c.model, input: part }),
            signal: AbortSignal.timeout(60_000),
          });
    if (!res.ok) throw new Error(`Embeddings ${res.status}`);
    if (c.kind === "tei") out.push(...((await res.json()) as number[][]));
    else {
      const body = (await res.json()) as { data?: { index: number; embedding: number[] }[] };
      const rows = [...(body.data ?? [])].sort((a, b) => a.index - b.index).map((d) => normalize(d.embedding));
      if (rows.length !== part.length) throw new Error("Embeddings: wrong number of vectors");
      out.push(...rows);
    }
  }
  return out;
}

/** Unit length, like TEI's normalize: true (the label models expect it). */
function normalize(v: number[]): number[] {
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / n);
}

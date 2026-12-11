export interface GranolaNote {
  id: string;
  title: string;
  created_at: string;
  attendees?: { name?: string; email?: string }[];
  summary?: string;
}

export async function listNotes(apiKey: string, updatedAfter: string): Promise<GranolaNote[]> {
  const url = new URL("https://public-api.granola.ai/v1/notes");
  url.searchParams.set("updated_after", updatedAfter);
  const res = await fetch(url, { headers: { Authorization: `Bearer ${apiKey}` } });
  if (!res.ok) throw new Error(`Granola list failed: ${res.status}`);
  const body = (await res.json()) as { notes?: GranolaNote[]; data?: GranolaNote[] };
  return body.notes ?? body.data ?? [];
}

const PROMISE = /\b(I'?ll|I will|we'?ll|let me)\s+(send|share|draft|intro|introduce|follow up|get back)/i;

export function spokenPromises(transcript: string): string[] {
  return transcript
    .split(/(?<=[.!?])\s+/)
    .filter((s) => PROMISE.test(s))
    .map((s) => s.trim());
}

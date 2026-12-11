import type { Artifact, CrmPayload, MessagePayload, OfferPayload, Payload } from "./types";

export function isMessage(a: Pick<Artifact, "kind">) {
  return a.kind === "reply_email" || a.kind === "reply_whatsapp" || a.kind === "reply_linkedin" || a.kind === "reply_slack";
}

export function textOf(kind: Artifact["kind"], p: Payload): string {
  if (kind === "offer_doc") return (p as OfferPayload).docMd;
  if (kind === "crm_update") return (p as CrmPayload).changes.map((c) => `${c.field}: ${c.to}`).join("\n");
  if ("body" in p) return (p as MessagePayload).body;
  return "";
}

export function withText(kind: Artifact["kind"], p: Payload, text: string): Payload {
  if (kind === "offer_doc") return { ...(p as OfferPayload), docMd: text };
  if ("body" in p) return { ...(p as MessagePayload), body: text };
  return p;
}

export function mapSentences(text: string, keep: (sentence: string) => boolean): string {
  const lines = text.split("\n").map((line) => {
    if (!line.trim()) return line;
    const parts = line.split(/(?<=[.!?])\s+/);
    const kept = parts.filter(keep);
    return kept.length ? kept.join(" ") : null;
  });
  return lines.filter((l): l is string => l !== null).join("\n").replace(/\n{3,}/g, "\n\n");
}

const WORD = /[\p{L}\p{N}€%]+/gu;
export function similarity(a: string, b: string): number {
  const wa = a.toLowerCase().match(WORD) ?? [];
  const wb = b.toLowerCase().match(WORD) ?? [];
  if (!wa.length && !wb.length) return 1;
  const counts = new Map<string, number>();
  for (const w of wa) counts.set(w, (counts.get(w) ?? 0) + 1);
  let shared = 0;
  for (const w of wb) {
    const n = counts.get(w) ?? 0;
    if (n > 0) {
      shared += 1;
      counts.set(w, n - 1);
    }
  }
  return (2 * shared) / (wa.length + wb.length);
}

/** How much of the shorter text's words appear in the longer one (0..1): a cut-down draft still scores high. */
export function overlap(a: string, b: string): number {
  const wa = a.toLowerCase().match(WORD) ?? [];
  const wb = b.toLowerCase().match(WORD) ?? [];
  const [short, long] = wa.length <= wb.length ? [wa, wb] : [wb, wa];
  if (!short.length) return 0;
  const counts = new Map<string, number>();
  for (const w of long) counts.set(w, (counts.get(w) ?? 0) + 1);
  let shared = 0;
  for (const w of short) {
    const n = counts.get(w) ?? 0;
    if (n > 0) {
      shared += 1;
      counts.set(w, n - 1);
    }
  }
  return shared / short.length;
}

export const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
export function weekdaysIn(text: string): string[] {
  const t = text.toLowerCase();
  return WEEKDAYS.filter((d) => t.includes(d));
}

export function euro(n: number): string {
  return "€" + n.toLocaleString("en-US");
}

export const DISCOUNT = /discount|\d+\s?% off/i;
export const HOURLY = /€\s?([\d,]+)\s?(?:\/|per )hour\s*\((?:approx\.|about|~)\s*(\d+)\s*hours?\)/gi;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };

export function plainText(text: string): string {
  if (!/<\/?[a-z][^>]*>|&[a-z#0-9]+;/i.test(text)) return text;
  return text
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|ol|ul|h\d)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&([a-z]+|#\d+);/gi, (m, k: string) => ENTITIES[k.toLowerCase()] ?? (k.startsWith("#") ? String.fromCharCode(Number(k.slice(1))) : m))
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

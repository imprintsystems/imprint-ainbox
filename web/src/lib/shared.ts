// Small runtime pieces of the backend's engine the screens need (the rest comes as types from src/api-types).
// Keep in step with imprint-inbox-backend/src/engine/importance.ts.
const ROLES: [RegExp, string][] = [
  [/co-?founder|mitgründer/i, "Cofounder"],
  [/colleague|kollege|kollegin|team|works? (at|in|for|with|on)|arbeitet|head of|\b(CEO|CTO|COO|CFO|manager|lead)\b/i, "Colleague"],
  [/\b(client|customer|kunde|kundin)\b/i, "Client"],
  [/\b(investor|investiert|business angel|VC)\b/i, "Investor"],
  [/\b(deal|offer|angebot|proposal|contract|vertrag|project|projekt|capstone|startup|company|firma|meeting)\b/i, "Work contact"],
];

import type { ChatFilter } from "@/engine/types";
import type { CardView } from "@/engine/view";

/** Same rules as imprint-inbox-backend/src/engine/filters.ts (matchesFilter): keep in step. */
export function matchesFilter(c: CardView, f: ChatFilter): boolean {
  if (f.labels?.length && !f.labels.every((l) => c.meta.labels.includes(l))) return false;
  if (f.channels?.length && !f.channels.some((ch) => c.channels.includes(ch))) return false;
  if (f.unread && !c.meta.unread) return false;
  if (f.needsReply && !c.meta.labels.includes("needs_reply")) return false;
  if (f.q) {
    const hay = [c.person.displayName, c.person.company ?? "", ...c.proof.map((s) => `${s.author ?? ""} ${s.subject ?? ""} ${s.rawText}`)].join(" ").toLowerCase();
    if (!f.q.toLowerCase().split(/\s+/).every((w) => hay.includes(w))) return false;
  }
  return true;
}

export const isEmptyFilter = (f: ChatFilter) => !f.labels?.length && !f.channels?.length && !f.unread && !f.needsReply && !f.q;

export function relationshipFrom(facts: string[]): string | null {
  for (const [re, label] of ROLES) if (facts.some((f) => re.test(f))) return label;
  return null;
}

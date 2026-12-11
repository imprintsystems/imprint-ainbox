import { id, log, now } from "@/db/store";
import { DISCOUNT, HOURLY, euro, mapSentences, similarity, textOf, weekdaysIn, withText, isMessage } from "./text";
import type { Artifact, CrmPayload, Domain, Lens, Payload, Person, Scope, Store, TransformKey } from "./types";

export function applyTransform(key: TransformKey, kind: Artifact["kind"], payload: Payload): Payload {
  const text = textOf(kind, payload);
  let next = text;
  if (key === "no_unprompted_discount") next = mapSentences(text, (s) => !DISCOUNT.test(s));
  if (key === "flat_fee")
    next = text.replace(HOURLY, (_m, rate: string, hours: string) => `${euro(Number(rate.replace(/,/g, "")) * Number(hours))} flat`);
  if (key === "sign_off_best_erik" && kind === "reply_email")
    next = text.replace(/\n\n(Cheers|Thanks|Best regards|Kind regards|Talk soon),?\n.*$/s, "\n\nBest,\nErik");
  if (key === "no_signoff" && kind !== "reply_email") next = text.replace(/\n\n(Best|Cheers|Thanks),?\n\w+\s*$/s, "");
  if (key === "short_reply" && isMessage({ kind })) {
    const paras = text.split("\n\n");
    next = paras.map((p, i) => (i === paras.length - 1 ? p : p.split(/(?<=[.!?])\s+/).slice(0, 2).join(" "))).join("\n\n");
  }
  return next === text ? payload : withText(kind, payload, next);
}

function lensesFor(store: Store, person: Person): Lens[] {
  return store.lenses.filter((l) => l.active && l.scope === person.scope && !!l.sample === !!person.sample).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function citationFor(lens: Lens): string {
  return `${lens.title} · ${lens.sourceLabel}`;
}

export function applyLenses(store: Store, person: Person, artifact: Artifact) {
  if (artifact.finalPayload || artifact.executedAt) return;
  let payload = artifact.draftPayload;
  let cited: Lens | undefined;
  const theyAskedForDiscount = store.signals.some((s) => s.personId === person.id && s.direction !== "outbound" && DISCOUNT.test(s.rawText));
  for (const lens of lensesFor(store, person)) {
    if (!lens.transform) continue;
    if (lens.transform === "no_unprompted_discount" && theyAskedForDiscount) continue;
    const next = applyTransform(lens.transform, artifact.kind, payload);
    if (next !== payload) {
      payload = next;
      if (!cited && !lens.sourceLabel.startsWith("from your")) cited = lens;
    }
  }
  artifact.payload = payload;
  artifact.learnedCitation = cited ? citationFor(cited) : undefined;
  artifact.citedLensId = cited?.id;
}

interface Judgment {
  domain: Domain;
  ruleKey: string;
  title: string;
  instruction: string;
  transform?: TransformKey;
  policy: boolean;
}

export function detectJudgments(kind: Artifact["kind"], draft: Payload, final: Payload): Judgment[] {
  if (kind === "crm_update") {
    const a = draft as CrmPayload;
    const b = final as CrmPayload;
    return b.changes
      .filter((c) => a.changes.find((x) => x.field === c.field)?.to !== c.to)
      .map((c) => ({
        domain: "crm" as const,
        ruleKey: `crm_${c.field.toLowerCase().replace(/\W+/g, "_")}`,
        title: `${c.field}: ${c.to}`,
        instruction: `After calls like this, set ${c.field} to "${c.to}".`,
        policy: false,
      }));
  }
  const before = textOf(kind, draft);
  const after = textOf(kind, final);
  if (similarity(before, after) > 0.97 && Math.abs(before.length - after.length) < 12) return [];
  const out: Judgment[] = [];
  if (DISCOUNT.test(before) && !DISCOUNT.test(after))
    out.push({
      domain: "pricing",
      ruleKey: "no_unprompted_discount",
      title: "No unprompted discounts",
      instruction: "Don't offer a discount unless they ask for one.",
      transform: "no_unprompted_discount",
      policy: true,
    });
  HOURLY.lastIndex = 0;
  if (HOURLY.test(before) && /flat/i.test(after) && !/\/hour|per hour/i.test(after))
    out.push({
      domain: kind === "offer_doc" ? "offer_structure" : "pricing",
      ruleKey: "flat_fee",
      title: "Flat fees, not hourly",
      instruction: "Quote flat fees, not hourly breakdowns.",
      transform: "flat_fee",
      policy: true,
    });
  HOURLY.lastIndex = 0;
  const dBefore = weekdaysIn(before);
  const dAfter = weekdaysIn(after);
  if (dAfter.length && dAfter.join() !== dBefore.join())
    out.push({
      domain: "scheduling",
      ruleKey: `prefers_${dAfter[0]}`,
      title: `Prefers ${dAfter[0][0].toUpperCase()}${dAfter[0].slice(1)}`,
      instruction: `Moved timing to ${dAfter[0]}.`,
      policy: false,
    });
  if (after.length < before.length * 0.65)
    out.push({
      domain: "tone",
      ruleKey: "short_reply",
      title: "Shorter replies",
      instruction: "Keep replies to two sentences per paragraph.",
      transform: "short_reply",
      policy: false,
    });
  if (!out.length)
    out.push({ domain: "tone", ruleKey: "rewrite", title: "Rewrote draft", instruction: "Rewrote the draft by hand.", policy: false });
  return out;
}

export function learnFromEdit(
  store: Store,
  person: Person,
  artifact: Artifact,
  final: Payload,
  source: "edit_diff" | "shadow_diff" | "offer_pair" = "edit_diff",
): string | null {
  const judgments = detectJudgments(artifact.kind, artifact.payload, final);
  const label = `per ${person.company ?? person.displayName.split(" ")[0]} edit`;
  let learned: string | null = null;
  for (const j of judgments) {
    store.precedents.unshift({
      id: id("prec"),
      scope: person.scope,
      source,
      domain: j.domain,
      ruleKey: j.ruleKey,
      situation: `${artifact.kind} for ${person.displayName}`,
      originalDraft: textOf(artifact.kind, artifact.payload),
      userDecision: textOf(artifact.kind, final),
      extractedRule: j.instruction,
      createdAt: now(store),
    });
    log(store, "precedent", `${person.scope}/${j.domain}: ${j.instruction}`);
    const lens = compileLens(store, person.scope, j, label, person.sample);
    if (lens && !learned) learned = lens.instruction;
  }
  return learned;
}

function compileLens(store: Store, scope: Scope, j: Judgment, sourceLabel: string, sample?: boolean): Lens | null {
  const existing = store.lenses.find((l) => l.scope === scope && l.ruleKey === j.ruleKey && !!l.sample === !!sample);
  if (existing) {
    existing.confidence = Math.min(0.97, existing.confidence + 0.1);
    existing.active = true;
    existing.updatedAt = now(store);
    log(store, "lens", `Reinforced "${existing.title}" → ${existing.confidence.toFixed(2)}`);
    return existing;
  }
  const support = store.precedents.filter((p) => p.scope === scope && p.ruleKey === j.ruleKey).length;
  if (!j.policy && support < 2) return null;
  const lens: Lens = {
    id: id("lens"),
    scope,
    domain: j.domain,
    ruleKey: j.ruleKey,
    title: j.title,
    instruction: j.instruction,
    sourceLabel,
    confidence: j.policy ? 0.75 : 0.65,
    shareableWithTeam: false,
    active: true,
    transform: j.transform,
    updatedAt: now(store),
    sample: sample || undefined,
  };
  store.lenses.unshift(lens);
  log(store, "lens", `New ${scope} lens "${lens.title}" (${sourceLabel})`);
  return lens;
}

export function learnFromClarify(store: Store, person: Person, question: string, answer: string, rule: { title: string; instruction: string }) {
  store.precedents.unshift({
    id: id("prec"),
    scope: person.scope,
    source: "clarify_answer",
    domain: "pricing",
    ruleKey: `clarify_${rule.title.toLowerCase().replace(/\W+/g, "_")}`,
    situation: question,
    userDecision: answer,
    extractedRule: rule.instruction,
    createdAt: now(store),
  });
  log(store, "precedent", `Clarify answer: ${rule.instruction}`);
  return compileLens(
    store,
    person.scope,
    { domain: "pricing", ruleKey: `clarify_${rule.title.toLowerCase().replace(/\W+/g, "_")}`, title: rule.title, instruction: rule.instruction, policy: true },
    `per ${person.company ?? person.displayName} answer`,
    person.sample,
  );
}

export function refreshOpenDrafts(store: Store, scope: Scope) {
  for (const loop of store.loops) {
    if (loop.state !== "ready" && loop.state !== "needs_clarify") continue;
    const person = store.people.find((p) => p.id === loop.personId);
    if (!person || person.scope !== scope) continue;
    for (const a of store.artifacts.filter((x) => x.loopId === loop.id)) applyLenses(store, person, a);
  }
}

import { id, log, now } from "@/db/store";
import { autoExecute, track } from "./executor";
import { similarity, textOf } from "./text";
import type { Artifact, CrmPayload, Payload, Person, ShadowPattern, Store } from "./types";

export const GRADUATION_STREAK = 5;

export function patternFor(store: Store, key: string, scope: Person["scope"]): ShadowPattern | undefined {
  return store.shadowPatterns.find((p) => p.patternKey === key && p.scope === scope);
}

function sameCrm(a: CrmPayload, b: CrmPayload) {
  const norm = (p: CrmPayload) =>
    p.changes
      .map((c) => `${c.field}=${c.to.trim().toLowerCase()}`)
      .sort()
      .join("|");
  return norm(a) === norm(b);
}

export function payloadsMatch(kind: Artifact["kind"], predicted: Payload, actual: Payload) {
  if (kind === "crm_update") return sameCrm(predicted as CrmPayload, actual as CrmPayload);
  return similarity(textOf(kind, predicted), textOf(kind, actual)) > 0.9;
}

export function predict(store: Store, pattern: ShadowPattern, person: Person, payload: Payload) {
  store.shadowPredictions.unshift({ id: id("pred"), patternId: pattern.id, personId: person.id, predictedPayload: payload, createdAt: now(store) });
}

export function score(store: Store, pattern: ShadowPattern, person: Person, kind: Artifact["kind"], actual: Payload) {
  const pred = store.shadowPredictions.find((p) => p.patternId === pattern.id && p.personId === person.id && p.matched === undefined);
  if (!pred) return;
  pred.actualPayload = actual;
  pred.matched = payloadsMatch(kind, pred.predictedPayload, actual);
  pattern.lastEvaluatedAt = now(store);
  if (pred.matched) {
    pattern.consecutiveMatches += 1;
    log(store, "shadow_score", `${pattern.patternKey}: match for ${person.displayName} (${pattern.consecutiveMatches}/${GRADUATION_STREAK})`);
    if (pattern.consecutiveMatches >= GRADUATION_STREAK && !pattern.graduatedZeroTouch && !pattern.offerPending) {
      pattern.offerPending = true;
      log(store, "graduation", `${pattern.patternKey}: offering zero-touch after ${pattern.consecutiveMatches} matches`);
    }
  } else {
    pattern.consecutiveMatches = 0;
    store.precedents.unshift({
      id: id("prec"),
      scope: pattern.scope,
      source: "shadow_diff",
      domain: "crm",
      ruleKey: `shadow_${pattern.patternKey}`,
      situation: `${pattern.label} for ${person.displayName}`,
      originalDraft: textOf(kind, pred.predictedPayload),
      userDecision: textOf(kind, actual),
      extractedRule: "You logged it differently than predicted.",
      createdAt: now(store),
    });
    log(store, "shadow_score", `${pattern.patternKey}: mismatch for ${person.displayName}, streak reset`);
  }
}

export function graduationText(pattern: ShadowPattern) {
  if (pattern.patternKey === "chat_reply") return `You sent my last ${pattern.consecutiveMatches} ${pattern.label} unchanged. Let it run?`;
  return `Matched your last ${pattern.consecutiveMatches} ${pattern.label}. Handle silently from now on?`;
}

export async function acceptGraduation(store: Store, key: string, scope: Person["scope"]) {
  const pattern = patternFor(store, key, scope);
  if (!pattern) return;
  pattern.graduatedZeroTouch = true;
  pattern.offerPending = false;
  if (!pattern.reversible) pattern.userExplicitlyEnabledOutward = true;
  log(store, "graduation", `${key}: graduated to zero-touch`);
  for (const loop of store.loops) {
    if (loop.graduationOffer?.patternKey === key) loop.graduationOffer = undefined;
    if (loop.state !== "ready") continue;
    const person = store.people.find((p) => p.id === loop.personId);
    if (!person || person.scope !== scope) continue;
    for (const a of store.artifacts.filter((x) => x.loopId === loop.id && x.shadowPatternKey === key && !x.executedAt))
      await autoExecute(store, loop, person, a, pattern);
  }
}

export function declineGraduation(store: Store, key: string, scope: Person["scope"]) {
  const pattern = patternFor(store, key, scope);
  if (!pattern) return;
  pattern.offerPending = false;
  pattern.consecutiveMatches = 0;
  for (const loop of store.loops) if (loop.graduationOffer?.patternKey === key) loop.graduationOffer = undefined;
}

export function askAgain(store: Store, key: string, scope: Person["scope"]) {
  const pattern = patternFor(store, key, scope);
  if (!pattern) return;
  pattern.graduatedZeroTouch = false;
  pattern.offerPending = false;
  pattern.consecutiveMatches = 0;
  log(store, "graduation", `${key}: back to asking every time`);
}

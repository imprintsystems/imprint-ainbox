import { emptyStore, log } from "@/db/store";
import { settle } from "./executor";
import { backtestSignals, seedWorkspace } from "./fixtures";
import { ingest } from "./stitcher";
import type { Store } from "./types";

export async function setSample(store: Store, on: boolean) {
  if (on === !!store.sample?.on) return;
  if (on) {
    const s = emptyStore();
    seedWorkspace(s);
    for (const sig of backtestSignals(Date.now())) ingest(s, sig);
    await settle();
    for (const p of s.people) p.sample = true;
    for (const l of s.lenses) l.sample = true;
    for (const p of s.shadowPatterns) p.sample = true;
    const crm = Object.keys(s.crm).filter((k) => !store.crm[k]);
    store.people.push(...s.people);
    store.loops.push(...s.loops);
    store.signals.push(...s.signals);
    store.artifacts.push(...s.artifacts);
    store.receipts.push(...s.receipts);
    store.lenses.push(...s.lenses);
    store.neverRules.push(...s.neverRules);
    store.shadowPatterns.push(...s.shadowPatterns);
    store.shadowPredictions.push(...s.shadowPredictions);
    store.precedents.push(...s.precedents);
    for (const k of crm) store.crm[k] = s.crm[k];
    store.sample = { on: true, crm, ids: [...s.neverRules.map((r) => r.id), ...s.precedents.map((p) => p.id)] };
    log(store, "ingest", `Sample deals on: ${s.people.length} sample people`);
    return;
  }
  const people = new Set(store.people.filter((p) => p.sample).map((p) => p.id));
  const loops = new Set(store.loops.filter((l) => people.has(l.personId)).map((l) => l.id));
  const ids = new Set(store.sample?.ids ?? []);
  store.people = store.people.filter((p) => !people.has(p.id));
  store.loops = store.loops.filter((l) => !loops.has(l.id));
  store.signals = store.signals.filter((x) => !people.has(x.personId));
  store.artifacts = store.artifacts.filter((a) => !loops.has(a.loopId));
  store.receipts = store.receipts.filter((r) => !people.has(r.personId));
  store.lenses = store.lenses.filter((l) => !l.sample);
  const patterns = new Set(store.shadowPatterns.filter((p) => p.sample).map((p) => p.id));
  store.shadowPatterns = store.shadowPatterns.filter((p) => !p.sample);
  store.shadowPredictions = store.shadowPredictions.filter((p) => !patterns.has(p.patternId) && !people.has(p.personId));
  store.neverRules = store.neverRules.filter((r) => !ids.has(r.id));
  store.precedents = store.precedents.filter((p) => !ids.has(p.id));
  for (const k of store.sample?.crm ?? []) delete store.crm[k];
  store.followups = (store.followups ?? []).filter((f) => !people.has(f.personId));
  store.sample = { on: false, crm: [], ids: [] };
  log(store, "ingest", "Sample deals off");
}

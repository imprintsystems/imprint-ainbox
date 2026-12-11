// Learned labels, next to the Gmail tables (db/gmail-db.ts):
// gmail_labels      the account's own labels (Label_…), names from labels.list
// gmail_embeddings  one vector per message, computed once
// label_models      one logistic model per label (labels/logistic.ts)
// label_auto        labels Imprint put on new mail (by the model or by jev), with the probability
// label_overrides   the owner's corrections in the app (add or remove), which win over everything
// label_teach       jev's answers on example mail for labels with few examples (half weight)
// label_state       per account: corrections since the last training, last training, jev's daily use
// label_writes      labels to put on (or take off) mail in Gmail, and the ones written (to tell their echo
//                   in Gmail's change history from the owner's own relabelling)
import { gmailDb, toStoredRow, type MessageSql, type StoredMessage } from "./gmail-db";

export const isUserLabel = (id: string) => id.startsWith("Label_");

export function setLabelNames(account: string, labels: { id: string; name: string }[]) {
  const d = gmailDb();
  d.prepare("DELETE FROM gmail_labels WHERE account = ?").run(account);
  const put = d.prepare("INSERT INTO gmail_labels (account, id, name) VALUES (?, ?, ?)");
  for (const l of labels) if (isUserLabel(l.id)) put.run(account, l.id, l.name);
  patchState(account, { labelsAt: Date.now() });
}

export function labelNames(account: string): { id: string; name: string }[] {
  return gmailDb().prepare("SELECT id, name FROM gmail_labels WHERE account = ? ORDER BY name").all(account) as { id: string; name: string }[];
}

export function recentMessages(account: string, limit: number): StoredMessage[] {
  return (gmailDb().prepare("SELECT * FROM gmail_messages WHERE account = ? AND labels NOT LIKE '%\"DRAFT\"%' ORDER BY at DESC LIMIT ?").all(account, limit) as MessageSql[]).map(toStoredRow);
}

export function messagesById(account: string, ids: string[]): StoredMessage[] {
  if (!ids.length) return [];
  return (gmailDb().prepare(`SELECT * FROM gmail_messages WHERE account = ? AND id IN (${ids.map(() => "?").join(",")})`).all(account, ...ids) as MessageSql[]).map(toStoredRow);
}

export function vectors(account: string, ids: string[]): Map<string, Float32Array> {
  const out = new Map<string, Float32Array>();
  for (let i = 0; i < ids.length; i += 500) {
    const part = ids.slice(i, i + 500);
    const rows = gmailDb().prepare(`SELECT id, vec FROM gmail_embeddings WHERE account = ? AND id IN (${part.map(() => "?").join(",")})`).all(account, ...part) as { id: string; vec: Uint8Array }[];
    for (const r of rows) out.set(r.id, new Float32Array(r.vec.buffer.slice(r.vec.byteOffset, r.vec.byteOffset + r.vec.byteLength)));
  }
  return out;
}

export function saveVectors(account: string, vecs: Map<string, number[]>) {
  const put = gmailDb().prepare("INSERT OR REPLACE INTO gmail_embeddings (account, id, vec) VALUES (?, ?, ?)");
  for (const [id, v] of vecs) put.run(account, id, new Uint8Array(new Float32Array(v).buffer));
}

export interface StoredModel {
  labelId: string;
  weights: number[];
  bias: number;
  positives: number;
  negatives: number;
  loss: number | null;
  trainedAt: number;
}

export function saveModel(account: string, m: StoredModel) {
  gmailDb()
    .prepare("INSERT OR REPLACE INTO label_models (account, label_id, weights, bias, positives, negatives, loss, trained_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(account, m.labelId, new Uint8Array(new Float32Array(m.weights).buffer), m.bias, m.positives, m.negatives, m.loss, m.trainedAt);
}

export function models(account: string): StoredModel[] {
  const rows = gmailDb().prepare("SELECT * FROM label_models WHERE account = ?").all(account) as { label_id: string; weights: Uint8Array; bias: number; positives: number; negatives: number; loss: number | null; trained_at: number }[];
  return rows.map((r) => ({
    labelId: r.label_id,
    weights: [...new Float32Array(r.weights.buffer.slice(r.weights.byteOffset, r.weights.byteOffset + r.weights.byteLength))],
    bias: r.bias,
    positives: r.positives,
    negatives: r.negatives,
    loss: r.loss,
    trainedAt: r.trained_at,
  }));
}

export function addAuto(account: string, id: string, labelId: string, prob: number, by: "model" | "jev") {
  gmailDb().prepare("INSERT OR REPLACE INTO label_auto (account, id, label_id, prob, by, at) VALUES (?, ?, ?, ?, ?, ?)").run(account, id, labelId, prob, by, Date.now());
  queueWrite(account, id, labelId, true);
}

/** Imprint labelled this mail with this label (model or jev). */
export function autoLabelled(account: string, id: string, labelId: string): boolean {
  return !!gmailDb().prepare("SELECT 1 FROM label_auto WHERE account = ? AND id = ? AND label_id = ?").get(account, id, labelId);
}

// ---- writing labels to Gmail

export interface LabelWrite {
  id: string;
  labelId: string;
  present: boolean;
  attempts: number;
}

/** The newest decision for a message's label wins (a correction replaces a pending auto label). */
export function queueWrite(account: string, id: string, labelId: string, present: boolean) {
  gmailDb()
    .prepare("INSERT INTO label_writes (account, id, label_id, present, state, attempts, at) VALUES (?, ?, ?, ?, 'pending', 0, ?) ON CONFLICT(account, id, label_id) DO UPDATE SET present = excluded.present, state = 'pending', attempts = 0, at = excluded.at")
    .run(account, id, labelId, present ? 1 : 0, Date.now());
}

export function pendingWrites(account: string, limit: number): LabelWrite[] {
  return (gmailDb().prepare("SELECT id, label_id, present, attempts FROM label_writes WHERE account = ? AND state = 'pending' ORDER BY at LIMIT ?").all(account, limit) as { id: string; label_id: string; present: number; attempts: number }[]).map((r) => ({
    id: r.id,
    labelId: r.label_id,
    present: !!r.present,
    attempts: r.attempts,
  }));
}

export function writeDone(account: string, w: LabelWrite, state: "written" | "gone" | "failed" | "pending") {
  gmailDb()
    .prepare("UPDATE label_writes SET state = ?, attempts = attempts + ?, written_at = CASE WHEN ? = 'written' THEN ? ELSE written_at END WHERE account = ? AND id = ? AND label_id = ?")
    .run(state, state === "written" ? 0 : 1, state, Date.now(), account, w.id, w.labelId);
}

export function writeCounts(account: string): { pending: number; failed: number; written: number } {
  const rows = gmailDb().prepare("SELECT state, COUNT(*) AS n FROM label_writes WHERE account = ? GROUP BY state").all(account) as { state: string; n: number }[];
  const n = (s: string) => rows.find((r) => r.state === s)?.n ?? 0;
  return { pending: n("pending"), failed: n("failed"), written: n("written") };
}

/** How long Gmail's change history may take to show Imprint's own write. */
const ECHO_MS = 60 * 60_000;

/** This change in Gmail is Imprint's own write coming back, not the owner relabelling. */
export function isOwnWrite(account: string, id: string, labelId: string, present: boolean): boolean {
  return !!gmailDb()
    .prepare("SELECT 1 FROM label_writes WHERE account = ? AND id = ? AND label_id = ? AND present = ? AND state = 'written' AND written_at > ?")
    .get(account, id, labelId, present ? 1 : 0, Date.now() - ECHO_MS);
}

export function wasAutoLabelled(account: string, id: string): boolean {
  return !!gmailDb().prepare("SELECT 1 FROM label_auto WHERE account = ? AND id = ? LIMIT 1").get(account, id);
}

/** The owner's decision. Made in the app, it also goes to Gmail; made in Gmail (write = false), it is already there. */
export function setOverride(account: string, id: string, labelId: string, present: boolean, write = true) {
  gmailDb().prepare("INSERT OR REPLACE INTO label_overrides (account, id, label_id, present, at) VALUES (?, ?, ?, ?, ?)").run(account, id, labelId, present ? 1 : 0, Date.now());
  if (write) queueWrite(account, id, labelId, present);
}

export function addTeach(account: string, id: string, labelId: string, present: boolean) {
  gmailDb().prepare("INSERT OR REPLACE INTO label_teach (account, id, label_id, present, at) VALUES (?, ?, ?, ?, ?)").run(account, id, labelId, present ? 1 : 0, Date.now());
}

type Mark = { id: string; label_id: string; present?: number; prob?: number; by?: string };

function rowsFor(table: string, account: string, ids?: string[]): Mark[] {
  if (!ids) return gmailDb().prepare(`SELECT * FROM ${table} WHERE account = ?`).all(account) as Mark[];
  const out: Mark[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    const part = ids.slice(i, i + 500);
    if (part.length) out.push(...(gmailDb().prepare(`SELECT * FROM ${table} WHERE account = ? AND id IN (${part.map(() => "?").join(",")})`).all(account, ...part) as Mark[]));
  }
  return out;
}

export interface ShownLabel {
  id: string;
  name: string;
  /** Put there by Imprint (model or jev), not by the owner or their Gmail filters. */
  auto: boolean;
}

/**
 * The labels to show on these messages: their Gmail labels (the owner's own), plus Imprint's, with the
 * owner's corrections in the app applied last.
 */
export function shownLabels(account: string, msgs: Pick<StoredMessage, "id" | "labels">[]): Record<string, ShownLabel[]> {
  const names = new Map(labelNames(account).map((l) => [l.id, l.name]));
  const ids = msgs.map((m) => m.id);
  const auto = rowsFor("label_auto", account, ids);
  const over = rowsFor("label_overrides", account, ids);
  const out: Record<string, ShownLabel[]> = {};
  for (const m of msgs) {
    const set = new Map<string, boolean>();
    const mine = new Set(auto.filter((a) => a.id === m.id).map((a) => a.label_id));
    // A label Imprint wrote to Gmail is still Imprint's ("auto") until the owner confirms it.
    for (const l of m.labels) if (isUserLabel(l)) set.set(l, mine.has(l));
    for (const l of mine) if (!set.has(l)) set.set(l, true);
    for (const o of over) if (o.id === m.id) (o.present ? set.set(o.label_id, false) : set.delete(o.label_id));
    out[m.id] = [...set].filter(([l]) => names.has(l)).map(([l, isAuto]) => ({ id: l, name: names.get(l)!, auto: isAuto }));
  }
  return out;
}

/**
 * Training examples for one label among these messages: the owner's Gmail labels and app corrections
 * (weight 1), jev's teaching answers (weight 0.5). Imprint's own labels never teach (no self-reinforcing).
 */
export function examplesFor(account: string, msgs: Pick<StoredMessage, "id" | "labels">[], labelId: string): { id: string; y: 0 | 1; w: number }[] {
  const over = new Map(rowsFor("label_overrides", account).filter((o) => o.label_id === labelId).map((o) => [o.id, !!o.present]));
  const teach = new Map(rowsFor("label_teach", account).filter((t) => t.label_id === labelId).map((t) => [t.id, !!t.present]));
  // Imprint's labels, also once written to Gmail, never teach unless the owner confirmed them (no self-training).
  const imprints = new Set(rowsFor("label_auto", account).filter((a) => a.label_id === labelId).map((a) => a.id));
  return msgs.flatMap((m) => {
    if (over.has(m.id)) return [{ id: m.id, y: over.get(m.id) ? (1 as const) : (0 as const), w: 1 }];
    if (imprints.has(m.id)) return [];
    if (m.labels.includes(labelId)) return [{ id: m.id, y: 1 as const, w: 1 }];
    if (teach.has(m.id)) return [{ id: m.id, y: teach.get(m.id) ? (1 as const) : (0 as const), w: 0.5 }];
    return [{ id: m.id, y: 0 as const, w: 1 }];
  });
}

export interface LabelState {
  corrections: number;
  trainedAt?: number;
  labelsAt?: number;
  jevDay?: string;
  jevTeach: number;
  jevUnsure: number;
  error?: string;
}

export function labelState(account: string): LabelState {
  const r = gmailDb().prepare("SELECT * FROM label_state WHERE account = ?").get(account) as
    | { corrections: number; trained_at: number | null; labels_at: number | null; jev_day: string | null; jev_teach: number; jev_unsure: number; error: string | null }
    | undefined;
  return r
    ? { corrections: r.corrections, trainedAt: r.trained_at ?? undefined, labelsAt: r.labels_at ?? undefined, jevDay: r.jev_day ?? undefined, jevTeach: r.jev_teach, jevUnsure: r.jev_unsure, error: r.error ?? undefined }
    : { corrections: 0, jevTeach: 0, jevUnsure: 0 };
}

const STATE_COLUMNS = { corrections: "corrections", trainedAt: "trained_at", labelsAt: "labels_at", jevDay: "jev_day", jevTeach: "jev_teach", jevUnsure: "jev_unsure", error: "error" } as const;

export function patchState(account: string, patch: Partial<LabelState>) {
  const d = gmailDb();
  d.prepare("INSERT OR IGNORE INTO label_state (account) VALUES (?)").run(account);
  const keys = (Object.keys(patch) as (keyof LabelState)[]).filter((k) => k in STATE_COLUMNS);
  if (!keys.length) return;
  d.prepare(`UPDATE label_state SET ${keys.map((k) => `${STATE_COLUMNS[k]} = ?`).join(", ")} WHERE account = ?`).run(...keys.map((k) => patch[k] ?? null), account);
}

/**
 * Another embedding model gives vectors that don't compare with the old ones (often not even the same
 * length): forget every vector and model, and train again from the owner's labels at the next tick.
 */
export function forgetVectors() {
  gmailDb().exec("DELETE FROM gmail_embeddings; DELETE FROM label_models; UPDATE label_state SET trained_at = NULL, corrections = 0, error = NULL");
}

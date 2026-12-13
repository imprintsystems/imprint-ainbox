// Learned labels for one Gmail account: in the app, and written to Gmail over IMAP (labels/writer.ts).
// - Training, per account, daily or after RETRAIN_AFTER corrections: the account's own labels with at
//   least LABEL_MIN examples among the RECENT newest messages get a logistic model over embeddings. A
//   new model replaces the old one only if it does no worse on the newest 20% (held out).
// - jev teaches: a label with TEACH_MIN..LABEL_MIN-1 examples gets jev's yes/no on recent mail
//   (JEV_TEACH_PER_DAY), counted at half weight.
// - New mail (from the change check), not bulk, without a label of the owner's yet: p >= APPLY is
//   labelled; UNSURE <= p < APPLY goes to jev (JEV_UNSURE_PER_DAY); below, nothing.
// - Corrections: a Gmail relabel of a mail Imprint labelled, or a change in the app.
// No labels of the owner's: nothing is learned or applied.
import { getAccount, type StoredMessage } from "@/db/gmail-db";
import { addAuto, addTeach, autoLabelled, examplesFor, isOwnWrite, isUserLabel, labelNames, labelState, messagesById, models, patchState, recentMessages, saveModel, saveVectors, setLabelNames, setOverride, vectors, wasAutoLabelled, writeCounts } from "@/db/labels-db";
import { log } from "@/db/store";
import { askFor, liveAsk, NOUL_NO, NOUL_YES, typesafeMode, typesafeModel, type Ask } from "@/engine/judgments";
import type { Store } from "@/engine/types";
import { gmailLabelNames } from "@/mail/labels";
import { embed, embeddingsOn, mailText } from "./embed";
import { loss, predict, train, type Example } from "./logistic";
import { notWatched } from "@/engine/watch";

export const LABEL_MIN = 10;
export const TEACH_MIN = 3;
const RECENT = 2000;
const TRAIN_EVERY_MS = 24 * 3_600_000;
export const RETRAIN_AFTER = 5;
const JEV_TEACH_PER_DAY = 50;
const JEV_UNSURE_PER_DAY = 50;
export const APPLY = () => Number(process.env.AINBOX_LABEL_APPLY ?? 0.65);
export const UNSURE = () => Number(process.env.AINBOX_LABEL_UNSURE ?? 0.35);

export const labellingOn = () => embeddingsOn();

/** jev for labels: live TypeSafe, a keyword stand-in in mock mode, or nothing. */
export function labelAsk(): Ask | null {
  const mode = typesafeMode();
  if (mode === "live") return liveAsk;
  if (mode === "local" || mode === "subscription" || mode === "codex") return askFor(mode);
  if (mode !== "mock") return null;
  return async (body) => {
    const mail = body.state.mail as { subject: string; text: string };
    const out: Record<string, { type: "noul"; noul: number }> = {};
    for (const [k, q] of Object.entries(body.questions)) {
      const name = String((q.criteria as { label?: string } | undefined)?.label ?? "").toLowerCase();
      out[k] = { type: "noul", noul: name && `${mail.subject} ${mail.text}`.toLowerCase().includes(name) ? 0.9 : 0.1 };
    }
    return out;
  };
}

const runs = new Map<string, Promise<void>>();

function today() {
  return new Date().toISOString().slice(0, 10);
}

/** Takes one of today's jev questions of this kind, if any are left. */
function jevQuota(account: string, kind: "teach" | "unsure"): boolean {
  const s = labelState(account);
  const fresh = s.jevDay !== today();
  const used = fresh ? 0 : kind === "teach" ? s.jevTeach : s.jevUnsure;
  if (used >= (kind === "teach" ? JEV_TEACH_PER_DAY : JEV_UNSURE_PER_DAY)) return false;
  patchState(account, { jevDay: today(), ...(fresh ? { jevTeach: 0, jevUnsure: 0 } : {}), [kind === "teach" ? "jevTeach" : "jevUnsure"]: used + 1 });
  return true;
}

async function ensureVectors(account: string, msgs: StoredMessage[]): Promise<Map<string, Float32Array>> {
  const have = vectors(account, msgs.map((m) => m.id));
  const missing = msgs.filter((m) => !have.has(m.id));
  if (missing.length) {
    const got = await embed(missing.map(mailText));
    const fresh = new Map(missing.map((m, i) => [m.id, got[i]]));
    saveVectors(account, fresh);
    for (const [id, v] of fresh) have.set(id, Float32Array.from(v));
  }
  return have;
}

function question(name: string, examples: string[]) {
  return {
    type: "noul" as const,
    instructions: `Does this email belong under the owner's Gmail label "${name}"?${examples.length ? ` Emails the owner put there: ${examples.map((e) => `"${e}"`).join("; ")}.` : ""}`,
    criteria: { label: name },
  };
}

const mailState = (m: StoredMessage) => ({ mail: { from: m.fromName ? `${m.fromName} <${m.from}>` : m.from, subject: m.subject, text: (m.text || m.snippet).slice(0, 1500) } });

async function refreshLabelNames(_store: Store, account: string) {
  const acc = getAccount(account);
  if (!acc || acc.provider !== "gmail") return;
  setLabelNames(account, await gmailLabelNames(acc));
  patchState(account, { labelsAt: Date.now() });
}

const naming = new Set<string>();

/** jev labels examples for a label that has a few but not enough. */
async function teach(account: string, msgs: StoredMessage[], label: { id: string; name: string }, ask: Ask) {
  const own = msgs.filter((m) => m.labels.includes(label.id));
  const seen = new Set(examplesFor(account, msgs, label.id).filter((e) => e.w === 0.5).map((e) => e.id));
  const examples = own.slice(0, 5).map((m) => m.subject);
  for (const m of msgs) {
    if (m.labels.includes(label.id) || seen.has(m.id) || m.labels.includes("SENT")) continue;
    if (!jevQuota(account, "teach")) return;
    const a = (await ask({ model: typesafeModel(), state: mailState(m), questions: { fits: question(label.name, examples) } })).fits;
    const p = a?.type === "noul" ? a.noul : undefined;
    if (p !== undefined && p >= NOUL_YES) addTeach(account, m.id, label.id, true);
    else if (p !== undefined && p <= NOUL_NO) addTeach(account, m.id, label.id, false);
  }
}

export async function trainAccount(store: Store, account: string, ask: Ask | null = labelAsk()) {
  const st = labelState(account);
  if (!st.labelsAt || Date.now() - st.labelsAt > TRAIN_EVERY_MS) await refreshLabelNames(store, account);
  const names = labelNames(account);
  const msgs = recentMessages(account, RECENT).filter(watchedSender(store, account));
  const positives = (id: string) => examplesFor(account, msgs, id).filter((e) => e.y === 1).length;
  if (ask)
    for (const l of names) {
      const own = msgs.filter((m) => m.labels.includes(l.id)).length;
      if (own >= TEACH_MIN && own < LABEL_MIN) await teach(account, msgs, l, ask);
    }
  const learnable = names.filter((l) => positives(l.id) >= LABEL_MIN);
  if (learnable.length) {
    const vecs = await ensureVectors(account, msgs);
    const existing = new Map(models(account).map((m) => [m.labelId, m]));
    // Newest first: the newest 20% are held out to compare the new model with the old one.
    const cut = Math.floor(msgs.length * 0.2);
    for (const l of learnable) {
      const all: (Example & { id: string })[] = examplesFor(account, msgs, l.id).map((e) => ({ ...e, x: vecs.get(e.id)! })).filter((e) => !!e.x);
      const held = all.slice(0, cut);
      const rest = all.slice(cut);
      const candidate = train(rest);
      const newLoss = loss(candidate, held);
      const old = existing.get(l.id);
      const oldLoss = old ? loss(old, held) : Infinity;
      if (old && newLoss > oldLoss) {
        log(store, "ingest", `Labels (${account}): kept the previous model for "${l.name}" (new one did worse)`);
        continue;
      }
      const final = train(all);
      saveModel(account, { labelId: l.id, ...final, positives: all.filter((e) => e.y === 1).length, negatives: all.filter((e) => e.y === 0).length, loss: Number.isFinite(newLoss) ? newLoss : null, trainedAt: Date.now() });
    }
  }
  patchState(account, { trainedAt: Date.now(), corrections: 0, error: undefined });
  log(store, "ingest", `Labels (${account}): ${learnable.length} of ${names.length} labels learned`);
}

/** New mail from the change check. Returns the labels applied, per message. */
/** Mail from a not-watched person never goes to the embeddings model or jev (engine/watch.ts). */
function watchedSender(store: Store, account: string) {
  const off = new Set(store.people.filter((p) => notWatched(p) && (!p.account || p.account === account)).flatMap((p) => p.identifiers.emails.map((e) => e.toLowerCase())));
  return (m: StoredMessage) => !off.has(m.from.toLowerCase());
}

export async function classifyNew(store: Store, account: string, ids: string[], ask: Ask | null = labelAsk()): Promise<Record<string, string[]>> {
  const ms = models(account);
  const applied: Record<string, string[]> = {};
  if (!labellingOn() || !ms.length || !ids.length) return applied;
  const msgs = messagesById(account, ids).filter((m) => !m.labels.includes("SENT") && !m.labels.includes("DRAFT") && !m.bulk && !m.labels.some(isUserLabel)).filter(watchedSender(store, account));
  if (!msgs.length) return applied;
  const names = new Map(labelNames(account).map((l) => [l.id, l.name]));
  const vecs = await ensureVectors(account, msgs);
  for (const m of msgs) {
    const x = vecs.get(m.id);
    if (!x) continue;
    const unsure: { labelId: string; p: number }[] = [];
    for (const model of ms) {
      if (!names.has(model.labelId)) continue;
      const p = predict(model, x);
      if (p >= APPLY()) {
        addAuto(account, m.id, model.labelId, p, "model");
        (applied[m.id] ??= []).push(model.labelId);
      } else if (p >= UNSURE()) unsure.push({ labelId: model.labelId, p });
    }
    if (unsure.length && ask && jevQuota(account, "unsure")) {
      const questions = Object.fromEntries(unsure.map((u, i) => [`l${i}`, question(names.get(u.labelId)!, [])]));
      const answers = await ask({ model: typesafeModel(), state: mailState(m), questions }).catch(() => ({}) as Record<string, never>);
      unsure.forEach((u, i) => {
        const a = (answers as Record<string, { type: string; noul?: number }>)[`l${i}`];
        if (a?.type === "noul" && (a.noul ?? 0) >= NOUL_YES) {
          addAuto(account, m.id, u.labelId, a.noul!, "jev");
          (applied[m.id] ??= []).push(u.labelId);
        }
      });
    }
  }
  const n = Object.values(applied).flat().length;
  if (n) log(store, "ingest", `Labels (${account}): ${n} label${n === 1 ? "" : "s"} on new mail`);
  return applied;
}

/**
 * A label changed in Gmail. Imprint's own writes coming back are ignored. On mail Imprint labelled, the
 * owner's change is a correction: removing (or keeping by re-adding) one of Imprint's labels is recorded as
 * the owner's decision for that label, so it teaches and is not written back.
 */
export function noteGmailRelabel(account: string, id: string, labelId?: string, present?: boolean) {
  if (labelId !== undefined && present !== undefined && isOwnWrite(account, id, labelId, present)) return;
  if (!wasAutoLabelled(account, id)) return;
  if (labelId !== undefined && present !== undefined && isUserLabel(labelId) && autoLabelled(account, id, labelId)) setOverride(account, id, labelId, present, false);
  patchState(account, { corrections: labelState(account).corrections + 1 });
}

/** The owner added or removed a label in the app. */
export function correctInApp(account: string, id: string, labelId: string, present: boolean) {
  if (!labelNames(account).some((l) => l.id === labelId)) throw new Error("Unknown label");
  setOverride(account, id, labelId, present);
  patchState(account, { corrections: labelState(account).corrections + 1 });
}

/** From the 10 s loop: train when due (daily, or after RETRAIN_AFTER corrections), once the import has enough mail. */
export function labelTick(store: Store, account: string) {
  if (!labellingOn() || runs.has(account)) return;
  const acc = getAccount(account);
  if (!acc || acc.expired) return;
  const st = labelState(account);
  // The owner's label names right after connecting (one cheap call), so their labels show and "+ Label"
  // works before the first training, which waits for the import (hours on a large mailbox).
  if (!st.labelsAt && !naming.has(account)) {
    naming.add(account);
    void refreshLabelNames(store, account)
      .catch((e: unknown) => log(store, "guard_block", `Labels (${account}): label names not read: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => naming.delete(account));
  }
  const enoughMail = acc.importDone || acc.imported >= RECENT;
  const due = st.trainedAt ? Date.now() - st.trainedAt > TRAIN_EVERY_MS || st.corrections >= RETRAIN_AFTER : enoughMail;
  if (!due) return;
  const run = trainAccount(store, account)
    .catch((e: unknown) => {
      const error = e instanceof Error ? e.message : String(e);
      patchState(account, { error, trainedAt: Date.now() - TRAIN_EVERY_MS + 3_600_000 });
      log(store, "guard_block", `Labels (${account}): training failed: ${error}`);
    })
    .finally(() => runs.delete(account));
  runs.set(account, run);
}

/** For tests. */
export async function labelRunsSettled() {
  await Promise.all(runs.values());
}

/** For /api/state: per account, what the labeller knows. */
export function labelStatus(account: string) {
  if (!labellingOn()) return { on: false as const };
  const st = labelState(account);
  return { on: true as const, learned: models(account).length, labels: labelNames(account).length, trainedAt: st.trainedAt, error: st.error, writes: writeCounts(account) };
}

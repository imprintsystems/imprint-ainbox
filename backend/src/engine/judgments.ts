import { assistantProblem, complete } from "@/integrations/claude";
import { llmChat } from "@/integrations/llm";
import { sortingChoice, type SortingChoice } from "@/settings/providers";
import { notWatched } from "./watch";
import { confidentRead } from "./asks";
import { log, now } from "@/db/store";
import type { Channel, Person, Role, Signal, Store } from "./types";

export const NOUL_YES = 0.7;
export const NOUL_NO = 0.3;
export const JUDGED_PER_DAY = 100;
const MESSAGES = 12;
const TEXT_MAX = 1500;

export type Yes = "yes" | "no" | "unsure";
export type Urgency = "can_wait" | "this_week" | "today";

export const KINDS: Record<Role, Record<string, string>> = {
  investor: {
    pitch: "A founder pitches their company for investment, and nobody the owner knows introduced them",
    warm_pitch: "A founder pitches their company for investment after an introduction by someone the owner knows",
    intro_request: "Someone asks the owner to introduce them to another person",
    portfolio_update: "A founder of a company the owner invested in shares news, numbers or asks for help",
    co_investor: "Another investor talks about a deal they could invest in together",
    lp: "An investor in the owner's fund, or a potential one, writes about the fund",
    personal: "A friend or family member writes about private life",
  },
  founder: {
    investor: "An investor writes about investing in the owner's company",
    customer: "A customer or potential customer writes about buying or using the product",
    candidate: "Someone applies for a job or talks about joining the team",
    partner: "A partner, supplier or advisor writes about working together",
    pitch: "Someone sells the owner a product or service they didn't ask for (agencies, outsourcing, recruiters, tools)",
    intro_request: "Someone asks the owner to introduce them to another person",
    personal: "A friend or family member writes about private life",
  },
  gtm: {
    customer: "A customer or potential customer writes about buying or using the product",
    prospect_reply: "A prospect answers the owner's outreach",
    partner: "A partner, reseller or supplier writes about working together",
    colleague: "Someone from the owner's own company writes about internal work",
    pitch: "Someone sells the owner a product or service they didn't ask for (agencies, outsourcing, recruiters, tools)",
    intro_request: "Someone asks the owner to introduce them to another person",
    personal: "A friend or family member writes about private life",
  },
};

export interface Judgment {
  key: string;
  at: number;
  asks: Yes;
  work: Yes;
  bulk: Yes;
  smallTalk: Yes;
  promise: Yes;
  urgency: Urgency;
  kind: string | null;
  raw: Record<string, number>;
  /** "patterns": TypeSafe was not asked because the patterns were confident (asks.ts, confidentRead). */
  by?: "typesafe" | "patterns";
  /** Which sorter was on (AINBOX_TYPESAFE) when this was made: switching sorter sorts again. */
  mode?: SortingMode;
}

export type SortingMode = "live" | "local" | "subscription" | "codex" | "mock" | "off";

type Answer = { type: "noul"; noul: number } | { type: "choice"; choice: string; probabilities: Record<string, number> } | { type: "score"; score: number; probabilities: Record<string, number> };
export type Ask = (body: TypeSafeRequest) => Promise<Record<string, Answer>>;

export interface TypeSafeRequest {
  model: string;
  state: Record<string, unknown>;
  questions: Record<string, { type: "noul" | "choice" | "score"; instructions: string; criteria?: unknown }>;
}

const CHANNEL_NAME: Partial<Record<Channel, string>> = { gmail: "email", whatsapp: "WhatsApp", linkedin: "LinkedIn", slack: "Slack" };
const first = (name: string) => name.split(" ")[0];
const stamp = (t: number) => new Date(t).toISOString().slice(0, 16).replace("T", " ");

function chatOf(store: Store, person: Person): Signal[] {
  return store.signals.filter((s) => s.personId === person.id && s.channel in CHANNEL_NAME && s.direction !== "meeting").sort((a, b) => a.occurredAt - b.occurredAt);
}

let patternsUsed = 0;
/** How many conversations the patterns sorted without asking TypeSafe (since start). */
export const patternsSorted = () => patternsUsed;

export function judgmentKey(store: Store, person: Person): string | null {
  const chat = chatOf(store, person);
  return chat.length ? chat[chat.length - 1].id : null;
}

export function freshJudgment(store: Store, person: Person): Judgment | null {
  const j = person.judgment;
  return j && j.key === judgmentKey(store, person) ? j : null;
}

export function buildRequest(store: Store, person: Person): TypeSafeRequest {
  const owner = store.owner.name || "the owner";
  const them = person.displayName;
  const chat = chatOf(store, person).slice(-MESSAGES);
  const last = chat[chat.length - 1];
  const role = store.owner.role;
  const subject = [...chat].reverse().find((s) => s.subject)?.subject;
  const state: Record<string, unknown> = {
    owner: role ? { name: owner, works_as: ROLE_LABEL[role] } : { name: owner },
    channel: CHANNEL_NAME[last?.channel ?? "gmail"] ?? "chat",
    other_person: {
      name: them,
      ...(person.company ? { company: person.company } : {}),
      ...(person.memory?.facts.length ? { what_owner_remembers: person.memory.facts.slice(0, 8) } : {}),
    },
    ...(subject ? { subject } : {}),
    messages: chat.map((s) => ({ from: s.direction === "outbound" ? owner : them, at: stamp(s.occurredAt), text: s.rawText.slice(0, TEXT_MAX) })),
  };
  const lastFromThem = `the last message from ${them} in \`messages\``;
  const questions: TypeSafeRequest["questions"] = {
    asks: { type: "noul", instructions: `Does ${lastFromThem} ask ${owner} to do, answer or decide something?`, criteria: { true: `${first(them)} asks a question, makes a request or waits for a decision from ${owner}`, false: `${first(them)} only shares news, thanks, confirms or reacts` } },
    work: { type: "noul", instructions: `Is this conversation between ${owner} and ${them} about work?`, criteria: { true: "Business, investing, a job, a customer, a deal, a project or an introduction", false: "Friends or family talking about private life" } },
    bulk: { type: "noul", instructions: `Was ${lastFromThem} written for many recipients at once?`, criteria: { true: "A newsletter, notification, receipt, marketing mail or automatic message", false: `A message ${first(them)} wrote to ${owner} personally, even if it is short or a template pitch with ${owner}'s name in it` } },
    small_talk: { type: "noul", instructions: `Is ${lastFromThem} only small talk, thanks or a reaction?` },
    promise: { type: "noul", instructions: `Did ${owner} promise in the conversation to do something later that is not done yet in \`messages\`?`, criteria: { true: `${owner} said they would send, check, introduce or come back with something, and no later message delivers it`, false: `${owner} promised nothing, or a later message already delivers it` } },
    urgency: { type: "score", instructions: `By when does ${owner} need to answer ${lastFromThem}?`, criteria: ["It can wait a week or more", "It needs an answer this week", "It needs an answer today"] },
  };
  if (role) {
    questions.kind = { type: "choice", instructions: `What is this conversation with ${them} about, for ${owner} as ${ROLE_LABEL[role]}?`, criteria: KINDS[role] };
    questions.kind_fits = { type: "noul", instructions: `Is this conversation with ${them} one of these: ${Object.values(KINDS[role]).join("; ")}?` };
  }
  return { model: typesafeModel(), state, questions };
}

const ROLE_LABEL: Record<Role, string> = { investor: "an investor", founder: "a startup founder", gtm: "a sales and partnerships lead" };

const yes = (p: number | undefined): Yes => (p === undefined ? "unsure" : p > NOUL_YES ? "yes" : p < NOUL_NO ? "no" : "unsure");

export function readAnswers(key: string, at: number, a: Record<string, Answer>): Judgment {
  const noul = (id: string) => {
    const x = a[id];
    return x?.type === "noul" ? x.noul : undefined;
  };
  const raw: Record<string, number> = {};
  for (const id of ["asks", "work", "bulk", "small_talk", "promise", "kind_fits"]) {
    const v = noul(id);
    if (v !== undefined) raw[id] = v;
  }
  const u = a.urgency;
  const urgency: Urgency = u?.type === "score" ? (u.score >= 1.5 ? "today" : u.score >= 0.5 ? "this_week" : "can_wait") : "can_wait";
  const k = a.kind;
  const kind = k?.type === "choice" && yes(noul("kind_fits")) !== "no" && (k.probabilities[k.choice] ?? 0) >= 0.5 ? k.choice : null;
  return { key, at, asks: yes(noul("asks")), work: yes(noul("work")), bulk: yes(noul("bulk")), smallTalk: yes(noul("small_talk")), promise: yes(noul("promise")), urgency, kind, raw };
}

/**
 * Who sorts: the owner's choice in the app, else the environment (settings/providers.ts).
 * "live" is TypeSafe; "local" a model server, "subscription" Claude Code and "codex" Codex answering the
 * same typed questions.
 */
export function typesafeMode(c: SortingChoice = sortingChoice()): SortingMode {
  return ({ typesafe: "live", openai: "local", "claude-cli": "subscription", "codex-cli": "codex", mock: "mock", off: "off" } as const)[c.kind];
}

/** Who answers the typed questions for this sorting mode (null: the inbox's own rules). */
export function askFor(mode: SortingMode = typesafeMode()): Ask | null {
  return { live: liveAsk, local: localAsk, subscription: cliAsk, codex: cliAsk, mock: mockAsk, off: null }[mode];
}

/** The TypeSafe model asked (jev). */
export function typesafeModel(): string {
  const c = sortingChoice();
  return (c.kind === "typesafe" && c.model) || "jev-latest";
}

/** The typed questions TypeSafe gets, as one prompt for your own model; its JSON goes back into TypeSafe's answer shapes. */
export function localPrompt(body: TypeSafeRequest): { system: string; user: string } {
  const lines: string[] = [];
  for (const [id, q] of Object.entries(body.questions)) {
    if (q.type === "noul") {
      const c = q.criteria as { true?: string; false?: string } | undefined;
      lines.push(`- "${id}": a number from 0 to 1, how likely the answer is yes. ${q.instructions}${c?.true ? ` Yes: ${c.true}.` : ""}${c?.false ? ` No: ${c.false}.` : ""}`);
    } else if (q.type === "score") {
      const levels = (q.criteria as string[] | undefined) ?? [];
      lines.push(`- "${id}": an integer level. ${q.instructions} ${levels.map((l, i) => `${i} = ${l}`).join("; ")}.`);
    } else {
      const options = (q.criteria as Record<string, string> | undefined) ?? {};
      lines.push(`- "${id}": one of ${Object.keys(options).map((k) => `"${k}"`).join(", ")}. ${q.instructions} ${Object.entries(options).map(([k, v]) => `${k}: ${v}`).join("; ")}.`);
    }
  }
  return {
    system: `You read one conversation and answer typed questions about it. Reply with a single JSON object with exactly these keys:\n${lines.join("\n")}\nAnswer from the conversation only. No other text.`,
    user: JSON.stringify(body.state),
  };
}

export function readLocal(body: TypeSafeRequest, text: string): Record<string, Answer> {
  const json = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as Record<string, unknown>;
  const out: Record<string, Answer> = {};
  for (const [id, q] of Object.entries(body.questions)) {
    const v = json[id];
    if (q.type === "noul") {
      const n = typeof v === "boolean" ? (v ? 1 : 0) : Number(v);
      if (Number.isFinite(n)) out[id] = { type: "noul", noul: Math.min(1, Math.max(0, n)) };
    } else if (q.type === "score") {
      const n = Number(v);
      if (Number.isFinite(n)) out[id] = { type: "score", score: n, probabilities: {} };
    } else if (typeof v === "string" && v in ((q.criteria as Record<string, string> | undefined) ?? {})) {
      out[id] = { type: "choice", choice: v, probabilities: { [v]: 0.8 } };
    }
  }
  return out;
}

/** Your own server answers instead of TypeSafe (AINBOX_TYPESAFE=local). */
export const localAsk: Ask = async (body) => {
  const p = localPrompt(body);
  const c = sortingChoice();
  if (c.kind !== "openai") throw new Error("Sorting is not set to a model server");
  const text = await llmChat([{ role: "system", content: p.system }, { role: "user", content: p.user }], { maxTokens: 300, json: true, temperature: 0 }, c);
  if (!text) throw new Error("Your model server did not answer");
  return readLocal(body, text);
};

/** Claude Code or Codex with the owner's own login answers, like a model server would. */
export const cliAsk: Ask = async (body) => {
  const p = localPrompt(body);
  const c = sortingChoice();
  if (c.kind !== "claude-cli" && c.kind !== "codex-cli") throw new Error("Sorting is not set to Claude or Codex");
  const text = await complete(p.system, p.user, 300, c);
  if (!text) throw new Error(`${c.kind === "claude-cli" ? "Claude Code" : "Codex"} did not answer: ${assistantProblem() ?? "is it installed and signed in?"}`);
  return readLocal(body, text);
};

const g = globalThis as unknown as { __typesafeLast?: { at: number; request: TypeSafeRequest; error?: string } };

export function lastTypeSafeRequest() {
  return g.__typesafeLast ?? null;
}

export const liveAsk: Ask = async (body) => {
  g.__typesafeLast = { at: Date.now(), request: body };
  const c = sortingChoice();
  if (c.kind !== "typesafe") throw new Error("Sorting is not set to TypeSafe");
  const res = await fetch(`${c.url || "https://api.typesafe.ai"}/v1/systemone`, {
    method: "POST",
    headers: { Authorization: `Bearer ${c.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`TypeSafe ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const out = (await res.json()) as { answers: Record<string, Answer> };
  return out.answers;
};

const ASKING = /\?|\b(can you|could you|would you|let me know|please|bitte|kannst du|könntest du|chasch)\b/i;
const BULK = /\b(unsubscribe|newsletter|webinar|no-?reply|% off|sale ends)\b/i;
const SMALL = /^(thanks?|thank you|danke|merci|ok|okay|super|great|cool|nice|haha|lol|👍|🙏|😂|❤️)[\s!.]*$/i;
const PROMISE = /\b(i'?ll|i will|let me|ich schick|ich melde)\b/i;
const PITCH = /\b(raising|pre-?seed|seed round|deck|pitch|investment|valuation)\b/i;
const INTRO = /\b(intro|introduce|connect me|vorstellen)\b/i;
const URGENT = /\b(today|tonight|asap|urgent|heute|by eod)\b/i;

export const mockAsk: Ask = async (body) => {
  const msgs = body.state.messages as { from: string; text: string }[];
  const owner = (body.state.owner as { name: string }).name;
  const theirs = msgs.filter((m) => m.from !== owner);
  const last = theirs[theirs.length - 1]?.text ?? "";
  const mine = msgs.filter((m) => m.from === owner).pop()?.text ?? "";
  const all = msgs.map((m) => m.text).join("\n");
  const n = (b: boolean): Answer => ({ type: "noul", noul: b ? 0.9 : 0.1 });
  const out: Record<string, Answer> = {
    asks: n(ASKING.test(last)),
    work: n(!/\b(mom|mum|dad|mami|papi|love|schatz)\b/i.test(all)),
    bulk: n(BULK.test(last)),
    small_talk: n(SMALL.test(last.trim())),
    promise: n(PROMISE.test(mine)),
    urgency: { type: "score", score: URGENT.test(last) ? 2 : ASKING.test(last) ? 1 : 0, probabilities: {} },
  };
  const options = body.questions.kind?.criteria as Record<string, string> | undefined;
  if (options) {
    const pick = INTRO.test(all) && "intro_request" in options ? "intro_request" : PITCH.test(all) && "pitch" in options ? "pitch" : PITCH.test(all) && "investor" in options ? "investor" : null;
    out.kind = { type: "choice", choice: pick ?? Object.keys(options)[0], probabilities: pick ? { [pick]: 0.85 } : {} };
    out.kind_fits = n(!!pick);
  }
  return out;
};

function today(store: Store) {
  return new Date(now(store)).toISOString().slice(0, 10);
}

export function useQuota(store: Store, what: "judged" | "drafts", max: number): boolean {
  const day = today(store);
  if (store.usage?.day !== day) store.usage = { day, judged: 0, drafts: 0 };
  if (store.usage[what] >= max) return false;
  store.usage[what]++;
  return true;
}

export async function judge(store: Store, person: Person, ask: Ask | null = askFor()): Promise<Judgment | null> {
  // Groups are sorted by code only (groupImportance): mentions and replies, never their whole text out.
  if (!ask || person.sample || person.group || store.owner.plain || notWatched(person)) return null;
  const key = judgmentKey(store, person);
  if (!key) return null;
  const mode = typesafeMode();
  if (person.judgment?.key === key && person.judgment.mode === mode) return person.judgment;
  // Clear cases (a reaction, a link; a real question about money, a date, a document or a decision from
  // someone TypeSafe already knows) are read with patterns; earlier answers (work or personal, kind) are kept.
  const chat = chatOf(store, person);
  const lastOut = chat.reduce((m, s) => (s.direction === "outbound" ? Math.max(m, s.occurredAt) : m), 0);
  const sure = confidentRead(chat.filter((s) => s.direction === "inbound" && s.occurredAt > lastOut).map((s) => s.rawText));
  const prev = person.judgment?.mode === mode ? person.judgment : undefined;
  // A confident question skips TypeSafe only once TypeSafe has judged this person: a cold pitch or a
  // newsletter often asks "about pricing?", and only TypeSafe tells those apart (kind, bulk).
  if (sure && (sure.key !== "ask" || prev)) {
    person.judgment = {
      key,
      at: now(store),
      asks: sure.key === "ask" ? "yes" : "no",
      smallTalk: sure.key === "low_signal" ? "yes" : "no",
      work: prev?.work ?? "unsure",
      bulk: prev?.bulk ?? "unsure",
      promise: "unsure",
      urgency: prev?.urgency ?? "can_wait",
      kind: prev?.kind ?? null,
      raw: {},
      by: "patterns",
      mode,
    };
    patternsUsed++;
    return person.judgment;
  }
  if (!useQuota(store, "judged", JUDGED_PER_DAY)) return null;
  try {
    const answers = await ask(buildRequest(store, person));
    person.judgment = { ...readAnswers(key, now(store), answers), mode };
    applyScope(person);
    return person.judgment;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (g.__typesafeLast) g.__typesafeLast.error = msg;
    log(store, "guard_block", `Sorting ${person.displayName} failed, using AInbox's own rules: ${msg}`);
    return null;
  }
}

function applyScope(person: Person) {
  const j = person.judgment;
  if (!j || person.scopeBy === "you" || person.scopeBy === "memory") return;
  if (person.scope === "personal" && j.work === "yes") {
    person.scope = "work";
    person.scopeBy = "judged";
  } else if (person.scope === "work" && person.scopeBy === "judged" && j.work === "no") {
    person.scope = "personal";
  }
}

export async function judgeAll(store: Store, people: Person[], ask?: Ask | null) {
  const queue = [...new Set(people)];
  const worker = async () => {
    for (let p = queue.shift(); p; p = queue.shift()) await judge(store, p, ask);
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
}

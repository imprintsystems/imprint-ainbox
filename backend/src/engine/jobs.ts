import { artifactsOf } from "./executor";
import { now } from "@/db/store";
import { openFollowups } from "./followups";
import type { Channel, Followup, Loop, ShadowPattern, Store } from "./types";

export type JobTone = "good" | "warn" | "muted" | "busy";

export interface JobView {
  key: string;
  title: string;
  blurb: string;
  app: Channel | "gdrive";
  loopIds: string[];
  personIds: string[];
  patterns: ShadowPattern[];
  latest?: string;
  status: { text: string; tone: JobTone };
  followups?: (Followup & { person: string; sample?: boolean })[];
}

interface JobDef {
  key: string;
  title: string;
  blurb: string;
  app: Channel | "gdrive";
  patternKeys: string[];
  matches: (store: Store, loop: Loop) => boolean;
  sampleOnly?: boolean;
  liveOnly?: boolean;
}

const has = (store: Store, loop: Loop, kind: string) => artifactsOf(store, loop).some((a) => a.kind === kind);

const kindOf = (s: Store, l: Loop) => s.people.find((p) => p.id === l.personId)?.judgment?.kind;

const isReply = (s: Store, l: Loop) => has(s, l, "reply_whatsapp") || has(s, l, "reply_linkedin") || has(s, l, "reply_slack");

const JOBS: JobDef[] = [
  { key: "promises", title: "Promises and follow-ups", blurb: "Catches what you promised and questions nobody answered, and brings them back with the follow-up drafted.", app: "whatsapp", patternKeys: [], matches: (_s, l) => l.triggerType === "followup_due" },
  { key: "replies", title: "Chat replies", blurb: "Drafts WhatsApp, LinkedIn and Slack replies the way you write them.", app: "whatsapp", patternKeys: ["chat_reply"], matches: (s, l) => l.triggerType !== "followup_due" && isReply(s, l) },
  { key: "passes", title: "Passes", liveOnly: true, blurb: "Drafts a short, kind no for cold pitches.", app: "gmail", patternKeys: [], matches: (s, l) => kindOf(s, l) === "pitch" },
  { key: "intros", title: "Intros", liveOnly: true, blurb: "Answers intro requests and asks for a note to forward.", app: "gmail", patternKeys: [], matches: (s, l) => kindOf(s, l) === "intro_request" },
  { key: "followups", title: "Call follow-ups", sampleOnly: true, blurb: "Catches what you promised on calls and drafts the follow-up.", app: "granola", patternKeys: [], matches: (_s, l) => l.triggerType === "granola_promise" },
  { key: "offers", title: "Offers", sampleOnly: true, blurb: "Drafts offers in the shape of your past proposals.", app: "gdrive", patternKeys: [], matches: (s, l) => has(s, l, "offer_doc") || !!l.offerUnlockPrompt || !!l.offerContext },
  { key: "attio", title: "Attio logging", sampleOnly: true, blurb: "Logs calls, stages and next steps to Attio.", app: "attio", patternKeys: ["crm_log_after_granola", "crm_log_deal_email"], matches: (s, l) => has(s, l, "crm_update") },
  { key: "briefs", title: "Meeting briefs", sampleOnly: true, blurb: "Pulls what's still open before every call.", app: "gcal", patternKeys: [], matches: (s, l) => has(s, l, "meeting_brief") },
  { key: "chasing", title: "Chasing", sampleOnly: true, blurb: "Brings back threads that went quiet.", app: "gmail", patternKeys: [], matches: (_s, l) => l.triggerType === "outbound_silence" || l.state === "waiting_on" },
  { key: "pitches", title: "Cold pitches", sampleOnly: true, blurb: "Archives sales pitches you never answer.", app: "gmail", patternKeys: ["archive_cold_pitch"], matches: (s, l) => has(s, l, "archive_cold_pitch") },
];

const RANK: Partial<Record<Loop["state"], number>> = { needs_clarify: 0, ready: 1, prepping: 2, waiting_on: 3 };

export function jobsView(store: Store): JobView[] {
  const live = !!store.chatRoutes;
  const showSample = !live || store.people.some((p) => p.sample);
  return JOBS.filter((j) => (j.sampleOnly ? showSample : j.key === "promises" || j.key === "replies" ? live : j.liveOnly ? live && (j.key !== "passes" || store.owner.role === "investor") : true)).map((j) => {
    const loops = store.loops
      .filter((l) => l.state !== "dismissed" && j.matches(store, l))
      .sort((a, b) => (RANK[a.state] ?? 9) - (RANK[b.state] ?? 9) || b.updatedAt - a.updatedAt);
    const patterns = store.shadowPatterns.filter((p) => j.patternKeys.includes(p.patternKey));
    const top = loops[0];
    const who = top ? store.people.find((p) => p.id === top.personId)?.displayName : undefined;
    let status: JobView["status"] = { text: "Nothing right now", tone: "muted" };
    if (j.key === "offers" && store.examples.length < 3) status = { text: "Needs 3 past proposals", tone: "warn" };
    else if (top?.state === "needs_clarify") status = { text: "Needs you", tone: "warn" };
    else if (top?.state === "ready") status = { text: "Draft ready", tone: "good" };
    else if (top?.state === "prepping") status = { text: "Working", tone: "busy" };
    else if (patterns.some((p) => p.graduatedZeroTouch)) status = { text: "Runs on its own", tone: "good" };
    else if (top?.state === "waiting_on") status = { text: `Waiting on ${loops.filter((l) => l.state === "waiting_on").length}`, tone: "muted" };
    else if (j.key === "promises" && openFollowups(store).length) {
      const due = openFollowups(store).filter((f) => f.dueAt <= now(store)).length;
      status = { text: due ? `${due} due` : `${openFollowups(store).length} open`, tone: due ? "warn" : "muted" };
    } else if (patterns[0]) status = { text: `Learning · ${Math.min(Math.max(...patterns.map((p) => p.consecutiveMatches)), 5)} of 5`, tone: "muted" };
    return {
      key: j.key,
      title: j.title,
      blurb: j.blurb,
      app: j.app,
      loopIds: loops.map((l) => l.id),
      personIds: [...new Set(loops.map((l) => l.personId))],
      patterns,
      latest: who,
      status,
      followups:
        j.key === "promises"
          ? (store.followups ?? [])
              .filter((f) => !f.doneAt || now(store) - f.doneAt < 3 * 86_400_000)
              .sort((a, b) => Number(!!a.doneAt) - Number(!!b.doneAt) || a.dueAt - b.dueAt)
              .map((f) => {
                const p = store.people.find((x) => x.id === f.personId);
                return { ...f, person: p?.displayName ?? "", sample: p?.sample };
              })
          : undefined,
    };
  });
}

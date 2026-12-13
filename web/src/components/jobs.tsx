import type { JobView } from "@/engine/jobs";
import type { Snapshot } from "@/engine/view";
import { AppIcon, Avatar, Name } from "./icons";
import { rowTime } from "./time";
import { Icon, Spinner } from "./ui";

function dueLabel(t: number, now: number) {
  const days = Math.round((t - now) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "tomorrow";
  return new Date(t).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
}

const TONE = { good: "text-good", warn: "text-warn", muted: "text-muted", busy: "text-muted" } as const;

function Status({ j }: { j: JobView }) {
  return (
    <span className={`flex items-center justify-end gap-1 text-[13px] ${TONE[j.status.tone]}`}>
      {j.status.tone === "busy" ? <Spinner size={11} /> : j.status.tone === "good" ? <Icon name="check" size={13} /> : j.status.tone === "warn" ? <Icon name="info" size={13} /> : null}
      {j.status.text}
    </span>
  );
}

function Progress({ matches, done }: { matches: number; done: boolean }) {
  return (
    <span className="flex w-20 gap-0.5">
      {Array.from({ length: 5 }).map((_, i) => (
        <span key={i} className={`h-1.5 flex-1 rounded-full ${done || i < matches ? "bg-good" : "bg-sunk"}`} />
      ))}
    </span>
  );
}

export function Jobs({ state, job, open, openChat, onMenu, act }: { state: Snapshot; job?: string; open: (key?: string) => void; openChat: (personId: string) => void; onMenu?: () => void; act: (url: string, body?: unknown) => Promise<unknown> }) {
  const j = state.jobs.find((x) => x.key === job);
  if (j) {
    const chats = state.chats.filter((c) => j.personIds.includes(c.person.id));
    return (
      <div className="h-full overflow-y-auto bg-surface">
        <div className="mx-auto max-w-[720px] px-5 pb-24 pt-5 md:px-8">
          <button onClick={() => open()} className="mb-5 text-[14px] text-muted hover:text-ink">‹ Jobs</button>
          <div className="flex items-start gap-4">
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-sunk"><AppIcon app={j.app} size={24} /></span>
            <div className="min-w-0 flex-1">
              <h1 className="text-[22px] font-semibold tracking-[-0.02em]">{j.title}</h1>
              <p className="text-muted">{j.blurb}</p>
            </div>
            <Status j={j} />
          </div>

          {j.followups && (
            <section className="mt-8">
              <h2 className="text-[13px] font-medium text-muted">What you said you'd do</h2>
              <div className="mt-2 divide-y divide-line rounded-2xl border border-line">
                {j.followups.map((f) => (
                  <div key={f.id} className={`flex items-start gap-3 px-4 py-3 ${f.doneAt ? "opacity-50" : ""}`} data-followup>
                    <button onClick={() => openChat(f.personId)} className="min-w-0 flex-1 text-left">
                      <div className="flex items-center gap-2">
                        <span className={`font-medium ${f.doneAt ? "line-through" : ""}`}>{f.title}</span>
                      </div>
                      <div className="text-[13px] text-muted">{f.person} · you wrote {rowTime(f.saidAt, state.now)}: “{f.quote.length > 140 ? `${f.quote.slice(0, 137)}...` : f.quote}”</div>
                    </button>
                    <div className="shrink-0 text-right text-[13px]">
                      {f.doneAt ? (
                        <span className="text-good">Done</span>
                      ) : (
                        <>
                          <div className={f.dueAt <= state.now ? "text-warn" : "text-muted"}>{f.dueAt <= state.now ? "Due" : `Due ${dueLabel(f.dueAt, state.now)}`}</div>
                          <button onClick={() => void act(`/api/followups/${f.id}/done`)} className="mt-0.5 text-muted hover:text-ink">Mark done</button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
                {!j.followups.length && <p className="px-4 py-4 text-[14px] text-muted">No open promises found in your chats yet. Imprint reads each chat once and again when it changes.</p>}
              </div>
            </section>
          )}

          {j.patterns.length > 0 && (
            <section className="mt-8">
              <h2 className="text-[13px] font-medium text-muted">Learning by watching you</h2>
              <div className="mt-2 divide-y divide-line rounded-2xl border border-line">
                {j.patterns.map((p) => (
                  <div key={p.id} className="flex items-center gap-3 px-4 py-3">
                    <span className="flex-1 first-letter:uppercase">{p.label}{p.patternKey === "chat_reply" ? ` · ${p.scope}` : ""}</span>
                    <span className="tabular text-[13px] text-muted">{p.graduatedZeroTouch ? "Runs on its own, with Undo" : `${Math.min(p.consecutiveMatches, 5)} of 5 matched you`}</span>
                    <Progress matches={p.consecutiveMatches} done={p.graduatedZeroTouch} />
                  </div>
                ))}
              </div>
              <p className="mt-2 px-1 text-[13px] text-faint">After 5 matches in a row Imprint asks to do this on its own. You can undo every time.</p>
            </section>
          )}

          {j.key === "offers" && state.examples.length < 3 && (
            <p className="mt-8 rounded-2xl border border-dashed border-line px-4 py-3 text-[14px]">
              Drop 3 past proposals on any deal chat, or connect your Proposals folder there. Imprint learns the structure, pricing format and terms.
            </p>
          )}

          <section className="mt-8">
            <h2 className="text-[13px] font-medium text-muted">Chats</h2>
            <div className="mt-2 divide-y divide-line rounded-2xl border border-line">
              {chats.map((c) => (
                <button key={c.person.id} onClick={() => openChat(c.person.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-sunk/50">
                  <Avatar name={c.person.displayName} hue={c.person.hue} src={c.person.avatar} alias={c.person.alias} size={32} />
                  <div className="min-w-0 flex-1">
                    <div className="font-medium"><Name name={c.person.displayName} alias={c.person.alias} /></div>
                    <div className="truncate text-[13px] text-muted">{c.loop?.summary}</div>
                  </div>
                  <span className="text-[12px] text-faint">{c.loop && rowTime(c.loop.updatedAt, state.now)}</span>
                </button>
              ))}
              {!chats.length && <p className="px-4 py-4 text-[14px] text-muted">Nothing for this job right now.</p>}
            </div>
          </section>
        </div>
      </div>
    );
  }
  return (
    <div className="h-full overflow-y-auto bg-surface">
      <div className="mx-auto max-w-[760px] px-5 pb-24 pt-5 md:px-8">
        <div className="flex items-center gap-2">
          {onMenu && <button onClick={onMenu} className="-ml-1 rounded-lg p-1.5 text-muted" aria-label="Menu"><Icon name="menu" size={18} /></button>}
          <h1 className="text-[22px] font-semibold tracking-[-0.02em]">Jobs</h1>
        </div>
        <p className="mt-1 text-muted">The chores Imprint does in the background. Each one learns from what you change.</p>
        <div className="mt-6 divide-y divide-line rounded-2xl border border-line">
          {state.jobs.map((x) => (
            <button key={x.key} onClick={() => open(x.key)} className="flex w-full items-center gap-4 px-4 py-3.5 text-left hover:bg-sunk/50">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sunk"><AppIcon app={x.app} size={20} /></span>
              <div className="min-w-0 flex-1">
                <div className="font-semibold">{x.title}</div>
                <div className="truncate text-[14px] text-muted">{x.blurb}</div>
              </div>
              <div className="shrink-0 text-right">
                <div className="text-[13px]">{x.latest ?? ""}</div>
                <Status j={x} />
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

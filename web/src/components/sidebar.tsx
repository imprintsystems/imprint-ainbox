import type { Channel } from "@/engine/types";
import type { Snapshot } from "@/engine/view";
import { AppIcon, channelName } from "./icons";
import { inBox, type Box } from "./inbox";
import { Icon, ImprintLogo, type IconName } from "./ui";

export type View = { kind: "box"; box: Box } | { kind: "jobs"; job?: string } | { kind: "memory" } | { kind: "newsletters" };

const APPS: Channel[] = ["gmail", "whatsapp", "linkedin", "slack", "granola"];

function Item({ active, onClick, icon, app, label, count, muted }: { active: boolean; onClick: () => void; icon?: IconName; app?: Channel; label: string; count?: number; muted?: boolean }) {
  return (
    <button onClick={onClick} className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-left text-[14px] ${active ? "bg-sunk font-medium text-ink" : "text-ink/80 hover:bg-sunk/60"}`}>
      <span className="flex w-4 justify-center text-muted">{app ? <AppIcon app={app} size={15} /> : icon ? <Icon name={icon} size={16} /> : null}</span>
      <span className="flex-1 truncate">{label}</span>
      {!!count && <span className={`tabular rounded-md px-1.5 text-[12px] ${muted ? "text-faint" : "bg-ink/[0.06] text-muted"}`}>{count}</span>}
    </button>
  );
}

export function Sidebar({ state, view, setView, onSearch, onCollapse, onSample }: { state: Snapshot; view: View; setView: (v: View) => void; onSearch: () => void; onCollapse?: () => void; onSample: (on: boolean) => void }) {
  const box = view.kind === "box" ? view.box : null;
  const needs = state.chats.filter((c) => inBox(c, "needs")).length;
  const other = state.chats.filter((c) => inBox(c, "other")).length;
  const apps = APPS.filter((a) => (a === "gmail" && state.live ? state.gmail.connected || state.sampleOn : state.chats.some((c) => c.channels.includes(a))));
  const jobsNeedYou = state.jobs.filter((j) => j.status.tone === "warn" || j.status.text === "Draft ready").length;
  const go = (b: Box) => setView({ kind: "box", box: b });
  return (
    <nav className="flex h-full flex-col px-2.5 pb-3 pt-3">
      <div className="flex items-center gap-2 px-2 pb-3">
        <span className="flex-1"><ImprintLogo height={22} /></span>
        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-sunk text-[12px] font-medium text-muted">{state.owner.name[0]}</span>
      </div>
      <button onClick={onSearch} className="mb-3 flex items-center gap-2 rounded-lg bg-sunk px-2.5 py-1.5 text-[14px] text-faint">
        <Icon name="search" size={15} />
        <span className="flex-1 text-left">Search</span>
        <span className="text-[11px]">⌘K</span>
      </button>
      <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto">
        <Item active={box === "needs"} onClick={() => go("needs")} icon="inbox" label="Needs you" count={needs} />
        <Item active={box === "other"} onClick={() => go("other")} icon="layers" label="Other" count={other} muted />
        <Item active={box === "all"} onClick={() => go("all")} icon="chats" label="All chats" />

        <p className="px-2.5 pb-1 pt-4 text-[12px] text-faint">Apps</p>
        {apps.map((a) => (
          <Item key={a} active={box === `app:${a}`} onClick={() => go(`app:${a}` as Box)} app={a} label={a === "granola" ? "Calls" : channelName(a)} />
        ))}
        {state.live && state.gmail.connected && <Item active={view.kind === "newsletters"} onClick={() => setView({ kind: "newsletters" })} icon="layers" label="Newsletters" muted />}

        <p className="px-2.5 pb-1 pt-4 text-[12px] text-faint">Imprint</p>
        <Item active={view.kind === "jobs"} onClick={() => setView({ kind: "jobs" })} icon="jobs" label="Jobs" count={jobsNeedYou} />
        <Item active={view.kind === "memory"} onClick={() => setView({ kind: "memory" })} icon="memory" label="Memory" />

        <p className="px-2.5 pb-1 pt-4 text-[12px] text-faint">More</p>
        <Item active={box === "waiting"} onClick={() => go("waiting")} icon="hourglass" label="Waiting" />
        <Item active={box === "snoozed"} onClick={() => go("snoozed")} icon="clock" label="Snoozed" />
        <Item active={box === "cleared"} onClick={() => go("cleared")} icon="check" label="Cleared" />
        <Item active={box === "archived"} onClick={() => go("archived")} icon="archive" label="Archived" />
      </div>
      {state.live && (
        <button onClick={() => onSample(!state.sampleOn)} className="mx-1 mt-2 flex items-center gap-2 rounded-lg px-1.5 py-1 text-left text-[13px] text-muted hover:text-ink" role="switch" aria-checked={state.sampleOn}>
          <span className={`relative h-4 w-7 shrink-0 rounded-full transition-colors ${state.sampleOn ? "bg-ink" : "bg-ink/15"}`}>
            <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-surface transition-all ${state.sampleOn ? "left-3.5" : "left-0.5"}`} />
          </span>
          <span className="flex-1">Sample deals</span>
        </button>
      )}
      <div className="flex items-center gap-2 px-1 pt-1">
        {state.live && state.bridges.configured ? (
          <span className="flex flex-1 items-center gap-1.5 px-1.5 py-1 text-[12px] text-faint" title={state.bridges.configured && state.bridges.error ? state.bridges.error : "WhatsApp and LinkedIn arrive as they are sent"}>
            <span className={`h-1.5 w-1.5 rounded-full ${state.bridges.configured && !state.bridges.error ? "bg-good" : "bg-warn"}`} />
            {state.bridges.configured && !state.bridges.error ? "Up to date" : "Chats delayed"}
          </span>
        ) : (
          <a href="/debug" className="flex-1 rounded-lg px-1.5 py-1 text-[13px] text-faint hover:text-ink">Demo controls</a>
        )}
        {onCollapse && (
          <button onClick={onCollapse} className="rounded-lg p-1.5 text-faint hover:bg-sunk hover:text-ink" title="Hide sidebar">
            <Icon name="sidebar" size={16} />
          </button>
        )}
      </div>
    </nav>
  );
}

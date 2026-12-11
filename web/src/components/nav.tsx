// The v1 sidebar: the inbox, needs reply, each app, labels, saved filters (like Hachi's boxes), archive, newsletters.
import { useState } from "react";
import type { Channel, ChatFilter } from "@/engine/types";
import type { CardView, Snapshot } from "@/engine/view";
import { AppIcon, channelName } from "./icons";
import { Icon, ImprintLogo, type IconName } from "./ui";

export type ListView = { kind: "list"; key: string; title: string; filter: ChatFilter; archived?: boolean; savedId?: string };
export type V1View = ListView | { kind: "settings" } | { kind: "newsletters" };

export const INBOX: ListView = { kind: "list", key: "inbox", title: "Inbox", filter: {} };
const APPS: Channel[] = ["gmail", "whatsapp", "linkedin", "slack"];
const live = (c: CardView) => !c.meta.archived && !c.meta.snoozed;

function Item({ active, onClick, icon, app, label, count, menu }: { active: boolean; onClick: () => void; icon?: IconName; app?: Channel; label: string; count?: number; menu?: React.ReactNode }) {
  return (
    <div className={`group relative flex items-center rounded-lg ${active ? "bg-sunk" : "hover:bg-sunk/60"}`}>
      <button onClick={onClick} className={`flex min-w-0 flex-1 items-center gap-2.5 px-2.5 py-[7px] text-left text-[14px] ${active ? "font-medium text-ink" : "text-ink/80"}`} data-nav={label}>
        <span className="flex w-4 shrink-0 justify-center text-muted">{app ? <AppIcon app={app} size={15} /> : icon ? <Icon name={icon} size={16} /> : null}</span>
        <span className="flex-1 truncate">{label}</span>
        {!!count && <span className={`tabular text-[12px] text-faint ${menu ? "group-hover:invisible" : ""}`}>{count}</span>}
      </button>
      {menu && <div className="absolute right-1 hidden group-hover:flex">{menu}</div>}
    </div>
  );
}

function Heading({ children, onAdd, addLabel }: { children: string; onAdd?: () => void; addLabel?: string }) {
  return (
    <div className="group flex items-center px-2.5 pb-1 pt-5 text-[12px] text-faint">
      <span className="flex-1">{children}</span>
      {onAdd && (
        <button onClick={onAdd} className="rounded p-0.5 opacity-0 hover:text-ink group-hover:opacity-100 focus:opacity-100" title={addLabel} aria-label={addLabel}>
          <Icon name="plus" size={13} />
        </button>
      )}
    </div>
  );
}

function Rename({ value, onDone }: { value: string; onDone: (v: string | null) => void }) {
  const [v, setV] = useState(value);
  return (
    <input
      autoFocus
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => onDone(v.trim() && v.trim() !== value ? v.trim() : null)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") onDone(v.trim() && v.trim() !== value ? v.trim() : null);
        if (e.key === "Escape") onDone(null);
      }}
      placeholder="Name"
      className="w-full rounded-lg bg-sunk px-2.5 py-[6px] text-[14px] outline-none ring-1 ring-line placeholder:text-faint"
      data-rename
    />
  );
}

export function Nav({
  state,
  view,
  setView,
  onSearch,
  onCollapse,
  act,
}: {
  state: Snapshot;
  view: V1View;
  setView: (v: V1View) => void;
  onSearch: () => void;
  onCollapse?: () => void;
  act: (url: string, body?: unknown) => Promise<unknown>;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const key = view.kind === "list" ? view.key : view.kind;
  const inbox = state.chats.filter(live);
  const count = (f: (c: CardView) => boolean) => inbox.filter(f).length;
  const apps = APPS.filter((a) => state.chats.some((c) => c.channels.includes(a)) || (a === "gmail" && state.gmail.connected) || (a === "slack" && state.slack.connected));
  const own = state.labels.filter((l) => !l.system);
  const builtIn = state.labels.filter((l) => l.system && l.id !== "needs_reply" && count((c) => c.meta.labels.includes(l.id)) > 0);
  const go = (v: ListView) => setView(v);
  const itemMenu = (onRename: () => void, onDelete: () => void, what: string) => (
    <>
      <button onClick={onRename} className="rounded p-1 text-faint hover:text-ink" title={`Rename ${what}`} aria-label={`Rename ${what}`}><Icon name="pencil" size={12} /></button>
      <button onClick={onDelete} className="rounded p-1 text-faint hover:text-ink" title={`Delete ${what}`} aria-label={`Delete ${what}`}><Icon name="close" size={12} /></button>
    </>
  );

  return (
    <nav className="flex h-full flex-col px-2.5 pb-3 pt-3">
      <div className="flex items-center gap-2 px-2 pb-3">
        <span className="flex-1"><ImprintLogo height={22} /></span>
        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-sunk text-[12px] font-medium text-muted">{(state.owner.name || "?")[0]}</span>
      </div>
      <button onClick={onSearch} className="mb-3 flex items-center gap-2 rounded-lg bg-sunk px-2.5 py-1.5 text-[14px] text-faint">
        <Icon name="search" size={15} />
        <span className="flex-1 text-left">Search</span>
        <span className="text-[11px]">/</span>
      </button>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Item active={key === "inbox"} onClick={() => go(INBOX)} icon="inbox" label="Inbox" count={count((c) => c.meta.unread)} />
        <Item active={key === "needs"} onClick={() => go({ kind: "list", key: "needs", title: "Needs reply", filter: { needsReply: true } })} icon="reply" label="Needs reply" count={count((c) => c.meta.labels.includes("needs_reply"))} />

        {apps.length > 0 && <Heading>Apps</Heading>}
        {apps.map((a) => (
          <Item key={a} active={key === `ch:${a}`} onClick={() => go({ kind: "list", key: `ch:${a}`, title: channelName(a), filter: { channels: [a] } })} app={a} label={channelName(a)} count={count((c) => c.meta.unread && c.channels.includes(a))} />
        ))}

        <Heading onAdd={() => setEditing("new-label")} addLabel="New label">Labels</Heading>
        {[...builtIn, ...own].map((l) =>
          editing === l.id ? (
            <Rename key={l.id} value={l.name} onDone={(v) => { setEditing(null); if (v) void act("/api/labels/rename", { id: l.id, name: v }); }} />
          ) : (
            <Item
              key={l.id}
              active={key === `lbl:${l.id}`}
              onClick={() => go({ kind: "list", key: `lbl:${l.id}`, title: l.name, filter: { labels: [l.id] } })}
              icon="tag"
              label={l.name}
              count={count((c) => c.meta.labels.includes(l.id))}
              menu={l.system ? undefined : itemMenu(() => setEditing(l.id), () => { if (window.confirm(`Delete the label “${l.name}”? Chats keep everything else.`)) { if (key === `lbl:${l.id}`) go(INBOX); void act("/api/labels/delete", { id: l.id }); } }, "label")}
            />
          ),
        )}
        {editing === "new-label" && <Rename value="" onDone={(v) => { setEditing(null); if (v) void act("/api/labels/create", { name: v }); }} />}

        {state.savedFilters.length > 0 && <Heading>Saved</Heading>}
        {state.savedFilters.map((f) =>
          editing === f.id ? (
            <Rename key={f.id} value={f.name} onDone={(v) => { setEditing(null); if (v) void act("/api/filters/update", { id: f.id, name: v }); }} />
          ) : (
            <Item
              key={f.id}
              active={key === `saved:${f.id}`}
              onClick={() => go({ kind: "list", key: `saved:${f.id}`, title: f.name, filter: f.filter, savedId: f.id })}
              icon="sliders"
              label={f.name}
              menu={itemMenu(() => setEditing(f.id), () => { if (key === `saved:${f.id}`) go(INBOX); void act("/api/filters/delete", { id: f.id }); }, "saved filter")}
            />
          ),
        )}

        <Heading>More</Heading>
        <Item active={key === "archived"} onClick={() => go({ kind: "list", key: "archived", title: "Archived", filter: {}, archived: true })} icon="archive" label="Archived" />
        {state.gmail.connected && <Item active={key === "newsletters"} onClick={() => setView({ kind: "newsletters" })} icon="layers" label="Newsletters" />}
      </div>
      <div className="flex items-center gap-1 px-1 pt-2">
        <button onClick={() => setView({ kind: "settings" })} className={`flex flex-1 items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-[14px] ${key === "settings" ? "bg-sunk text-ink" : "text-ink/80 hover:bg-sunk/60"}`} data-nav="Settings">
          <Icon name="settings" size={16} className="text-muted" /> Settings
          {state.live && <span className={`ml-auto mr-1 h-1.5 w-1.5 rounded-full ${state.bridges.configured && !state.bridges.error ? "bg-good" : "bg-warn"}`} title={state.bridges.configured && !state.bridges.error ? "Up to date" : "Chats delayed"} />}
        </button>
        {onCollapse && (
          <button onClick={onCollapse} className="rounded-lg p-1.5 text-faint hover:bg-sunk hover:text-ink" title="Hide sidebar">
            <Icon name="sidebar" size={16} />
          </button>
        )}
      </div>
    </nav>
  );
}

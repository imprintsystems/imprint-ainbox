// v1: one list across Gmail, WhatsApp, LinkedIn and Slack, newest first, with filters, labels and
// the conversation beside it. Keys: j/k move, e archive, l label, u unread, r reply, / search.
import { useEffect, useMemo, useRef, useState } from "react";
import type { Channel, ChatFilter } from "@/engine/types";
import type { CardView, Snapshot } from "@/engine/view";
import type { ApiResult } from "@/lib/api";
import { isEmptyFilter, matchesFilter } from "@/lib/shared";
import { ImprintMark } from "./conversation";
import { AppIcon, Avatar, channelName, Name } from "./icons";
import { LabelChip, LabelMenu, labelName } from "./labels";
import type { ListView } from "./nav";
import { Thread } from "./thread";
import { rowTime } from "./time";
import { Icon } from "./ui";

type Act = (url: string, body?: unknown, applyDelayMs?: number) => Promise<ApiResult>;

const APPS: Channel[] = ["gmail", "whatsapp", "linkedin", "slack"];
const ORDER = ["pitch", "intro", "waiting", "important", "bulk", "needs_reply"];
const lastOf = (c: CardView) => c.proof[c.proof.length - 1];
const mainChannel = (c: CardView): Channel => [...c.proof].reverse().find((s) => s.channel !== "granola" && s.channel !== "gcal")?.channel ?? c.channels[0];

function preview(c: CardView) {
  const last = lastOf(c);
  const who = last.direction === "outbound" ? "You: " : last.author ? `${last.author.split(" ")[0]}: ` : "";
  return who + (last.subject && last.channel === "gmail" ? `${last.subject} · ` : "") + last.rawText.replace(/\s+/g, " ");
}

/** The one label worth showing on a row: the owner's own first, then what sets the chat apart. Work and personal stay in the sidebar. */
function rowLabel(c: CardView, hide: string[]): string | undefined {
  const rank = (l: string) => (ORDER.includes(l) ? ORDER.indexOf(l) : -1);
  return c.meta.labels.filter((l) => !hide.includes(l) && l !== "work" && l !== "personal").sort((a, b) => rank(a) - rank(b))[0];
}

function merge(a: ChatFilter, b: ChatFilter): ChatFilter {
  const out: ChatFilter = {};
  const labels = [...new Set([...(a.labels ?? []), ...(b.labels ?? [])])];
  const channels = [...new Set([...(a.channels ?? []), ...(b.channels ?? [])])];
  if (labels.length) out.labels = labels;
  if (channels.length) out.channels = channels;
  if (a.unread || b.unread) out.unread = true;
  if (a.needsReply || b.needsReply) out.needsReply = true;
  if (a.notWatched || b.notWatched) out.notWatched = true;
  const q = [a.q, b.q].filter(Boolean).join(" ").trim();
  if (q) out.q = q;
  return out;
}

function Row({ c, state, now, active, hide, onClick, onArchive }: { c: CardView; state: Snapshot; now: number; active: boolean; hide: string[]; onClick: () => void; onArchive: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: "nearest" });
  }, [active]);
  const unread = c.meta.unread;
  const chip = rowLabel(c, hide);
  return (
    <div ref={ref} className={`group relative rounded-xl ${active ? "bg-sunk" : "hover:bg-sunk/60"}`}>
      <button onClick={onClick} className="flex w-full items-center gap-3.5 px-3 py-3 text-left" data-row={c.person.displayName} data-row-app={mainChannel(c)}>
        <span className="relative shrink-0">
          <Avatar name={c.person.displayName} hue={c.person.hue} src={c.person.avatar} alias={c.person.alias} size={40} />
          <span className="absolute -bottom-0.5 -right-0.5 rounded-full bg-surface p-[2px]"><AppIcon app={mainChannel(c)} size={13} /></span>
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            {unread && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-unread" aria-label="Unread" />}
            <span className={`min-w-0 flex-1 truncate ${unread ? "font-semibold" : "font-medium"}`}><Name name={c.person.displayName} alias={c.person.alias} /></span>
            {c.meta.notWatched && <span className="shrink-0 rounded-full border border-line px-1.5 text-[10.5px] text-faint" title="Not watched: no AI on this conversation" data-not-watched>no AI</span>}
            <span className={`tabular shrink-0 text-[12px] ${unread ? "text-ink" : "text-faint"} group-hover:invisible`}>{rowTime(lastOf(c).occurredAt, now)}</span>
          </div>
          <div className="mt-0.5 flex min-w-0 items-center gap-2">
            <p className={`min-w-0 flex-1 truncate text-[13.5px] ${unread ? "text-ink/85" : "text-muted"}`}>{preview(c)}</p>
            {chip && <LabelChip name={labelName(state, chip)} />}
          </div>
        </div>
      </button>
      <div className="absolute right-2 top-1.5 hidden rounded-lg bg-surface p-0.5 shadow-sm group-hover:flex">
        <button onClick={onArchive} className="rounded-md p-1 text-muted hover:bg-sunk hover:text-ink" title={c.meta.archived ? "Move to inbox (E)" : "Archive (E)"} aria-label="Archive"><Icon name="archive" size={14} /></button>
      </div>
    </div>
  );
}

function Pill({ on, onClick, children, title, ...data }: { on: boolean; onClick: () => void; children: React.ReactNode; title?: string; [data: `data-${string}`]: boolean | undefined }) {
  return (
    <button onClick={onClick} title={title} aria-pressed={on} {...data} className={`flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[13px] ${on ? "bg-ink text-ground" : "border border-line text-muted hover:text-ink"}`}>
      {children}
    </button>
  );
}

export function UnifiedInbox({
  state,
  act,
  view,
  mobile,
  searchSignal,
  onMenu,
  onSaved,
}: {
  state: Snapshot;
  act: Act;
  view: ListView;
  mobile: boolean;
  searchSignal: number;
  onMenu: () => void;
  onSaved: (v: ListView) => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // The same person's conversation on another app, shown next to the selected one ("Side by side").
  const [sideId, setSideId] = useState<string | null>(null);
  // Another chat picked (j/k, or from the list): side by side ends.
  useEffect(() => setSideId(null), [selectedId]);
  const [query, setQuery] = useState("");
  const [extra, setExtra] = useState<ChatFilter>({});
  const [labelPick, setLabelPick] = useState(false);
  const [searching, setSearching] = useState(false);
  const [filtering, setFiltering] = useState(false);
  const [naming, setNaming] = useState<string | null>(null);
  const [signals, setSignals] = useState({ focus: 0, label: 0 });
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setExtra({});
    setQuery("");
    setNaming(null);
    setSearching(false);
    setFiltering(false);
  }, [view.key]);
  useEffect(() => {
    if (searchSignal) setSearching(true);
  }, [searchSignal]);
  useEffect(() => {
    if (searching) search.current?.focus();
  }, [searching, searchSignal]);

  const local = merge(extra, query.trim() ? { q: query.trim() } : {});
  const filter = merge(view.filter, local);
  // With "Unread" on, a chat read here stays in the list until the filter goes off: otherwise opening the
  // first chat marks it read, it leaves, the next one opens, and the whole list empties in seconds.
  const keep = useRef(new Set<string>());
  if (!filter.unread) keep.current.clear();
  const list = useMemo(() => {
    const out = state.chats.filter(
      (c) => (view.archived ? c.meta.archived : !c.meta.archived && !c.meta.snoozed) && matchesFilter(keep.current.has(c.person.id) ? { ...c, meta: { ...c.meta, unread: true } } : c, filter),
    );
    if (filter.unread) for (const c of out) keep.current.add(c.person.id);
    return out.sort((a, b) => lastOf(b).occurredAt - lastOf(a).occurredAt);
  }, [state.chats, view.archived, filter]);
  const selected = state.chats.find((c) => c.person.id === selectedId) ?? (mobile ? undefined : list[0]);
  const idx = selected ? list.indexOf(selected) : -1;

  useEffect(() => {
    if (selected?.meta.unread) void act(`/api/people/${selected.person.id}/read`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.person.id, selected?.meta.unread]);

  const toggle = (k: "unread" | "needsReply" | "notWatched") => setExtra((f) => ({ ...f, [k]: !f[k] || undefined }));
  const toggleIn = (k: "channels" | "labels", v: string) =>
    setExtra((f) => {
      const cur = (f[k] ?? []) as string[];
      const next = cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v];
      return { ...f, [k]: next.length ? next : undefined };
    });

  useEffect(() => {
    if (mobile) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === "TEXTAREA" || t.tagName === "INPUT" || e.metaKey || e.ctrlKey || e.altKey) {
        if (e.key === "Escape" && t === search.current) {
          setQuery("");
          setSearching(false);
          t.blur();
        } else if (e.key === "Escape") t.blur();
        return;
      }
      if (e.key === "/") {
        e.preventDefault();
        setSearching(true);
        search.current?.focus();
      }
      if (e.key === "j" && idx < list.length - 1) setSelectedId(list[idx + 1].person.id);
      if (e.key === "k" && idx > 0) setSelectedId(list[idx - 1].person.id);
      if (e.key === "e" && selected) {
        const next = list[idx + 1] ?? list[idx - 1];
        void act(`/api/people/${selected.person.id}/${selected.meta.archived ? "unarchive" : "archive"}`);
        setSelectedId(next?.person.id ?? null);
      }
      if (e.key === "l" && selected) {
        e.preventDefault();
        setSignals((s) => ({ ...s, label: s.label + 1 }));
      }
      if (e.key === "u" && selected) void act(`/api/people/${selected.person.id}/${selected.meta.unread ? "read" : "unread"}`);
      if ((e.key === "r" || e.key === "Enter") && selected) {
        e.preventDefault();
        setSignals((s) => ({ ...s, focus: s.focus + 1 }));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [list, idx, mobile, selected, act]);

  const hide = [...(view.filter.labels ?? []), ...(view.filter.needsReply ? ["needs_reply"] : [])];
  const apps = APPS.filter((a) => state.chats.some((c) => c.channels.includes(a)));
  const canSave = !isEmptyFilter(local);
  const save = async (name: string) => {
    const r = (await act("/api/filters/save", { name, filter })) as ApiResult & { savedFilter?: { id: string; name: string; filter: ChatFilter } };
    setNaming(null);
    if (r.savedFilter) onSaved({ kind: "list", key: `saved:${r.savedFilter.id}`, title: r.savedFilter.name, filter: r.savedFilter.filter, savedId: r.savedFilter.id });
  };

  const showFilters = filtering || canSave;
  const header = (
    <div className="px-3 pb-1 pt-3">
      <div className="flex h-8 items-center gap-1 px-1">
        {mobile && <button onClick={onMenu} className="-ml-1 mr-1 rounded-lg p-1.5 text-muted" aria-label="Menu"><Icon name="menu" size={18} /></button>}
        <span className="tabular mr-1.5 text-[15px] font-semibold text-muted">{list.length}</span>
        <h1 className="flex-1 truncate text-[15px] font-semibold" data-list-title>{view.title}</h1>
        {!view.filter.unread && <Pill on={!!filter.unread} onClick={() => toggle("unread")} title="Only unread chats" data-unread-toggle>Unread</Pill>}
        <button onClick={() => setFiltering(!filtering)} className={`rounded-lg p-1.5 hover:text-ink ${showFilters ? "text-ink" : "text-muted"}`} title="Filter" aria-label="Filter" aria-pressed={showFilters} data-filter-toggle><Icon name="sliders" size={16} /></button>
      </div>
      {(searching || query) && (
        <div className="mt-2 flex items-center gap-2 rounded-lg bg-sunk px-3 py-1.5">
          <Icon name="search" size={14} className="text-faint" />
          <input ref={search} value={query} onChange={(e) => setQuery(e.target.value)} onBlur={() => !query && setSearching(false)} placeholder="Search people and messages" className="min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-faint" data-search />
        </div>
      )}
      {showFilters && (
      <div className="relative mt-2 flex items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none]" data-filters>
        {!view.filter.needsReply && <Pill on={!!filter.needsReply} onClick={() => toggle("needsReply")}>Needs reply</Pill>}
        <Pill on={!!filter.notWatched} onClick={() => toggle("notWatched")}>No AI</Pill>
        {apps.length > 1 && !view.filter.channels?.length && (
          <span className="flex h-7 shrink-0 items-center rounded-full border border-line px-0.5">
            {apps.map((a) => (
              <button key={a} onClick={() => toggleIn("channels", a)} title={channelName(a)} aria-label={channelName(a)} aria-pressed={!!extra.channels?.includes(a)} className={`flex h-6 w-7 items-center justify-center rounded-full ${extra.channels?.includes(a) ? "bg-ink/90" : "opacity-60 hover:opacity-100"}`} data-channel-filter={a}>
                <AppIcon app={a} size={13} />
              </button>
            ))}
          </span>
        )}
        <Pill on={!!extra.labels?.length} onClick={() => setLabelPick(!labelPick)} title="Filter by label">
          <Icon name="tag" size={13} />
          {extra.labels?.length ? extra.labels.map((l) => labelName(state, l)).join(", ") : "Label"}
        </Pill>
        {canSave && !naming && (
          <button onClick={() => setNaming("")} className="ml-auto shrink-0 px-1.5 text-[13px] text-muted hover:text-ink" data-save-filter>Save</button>
        )}
      </div>
      )}
      {labelPick && (
        <LabelMenu state={state} on={extra.labels ?? []} onToggle={(id) => toggleIn("labels", id)} onCreate={async () => undefined} onClose={() => setLabelPick(false)} className="absolute mt-1" />
      )}
      {naming !== null && (
        <form onSubmit={(e) => { e.preventDefault(); if (naming.trim()) void save(naming.trim()); }} className="mt-2 flex items-center gap-2 rounded-xl border border-line px-3 py-1">
          <Icon name="sliders" size={14} className="text-faint" />
          <input autoFocus value={naming} onChange={(e) => setNaming(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setNaming(null)} placeholder="Name this filter" className="min-w-0 flex-1 bg-transparent py-1 text-[14px] outline-none placeholder:text-faint" data-filter-name />
          <button type="submit" className="text-[13px] font-medium">Save</button>
        </form>
      )}
    </div>
  );

  const listPane = (
    <div className="flex h-full min-h-0 flex-col">
      {header}
      <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-4" data-list>
        {list.map((c) => (
          <Row
            key={c.person.id}
            c={c}
            state={state}
            now={state.now}
            active={!mobile && c === selected}
            hide={hide}
            onClick={() => setSelectedId(c.person.id)}
            onArchive={() => act(`/api/people/${c.person.id}/${c.meta.archived ? "unarchive" : "archive"}`)}
          />
        ))}
        {!list.length && (
          <div className="px-6 pt-20 text-center">
            <p className="text-[16px] font-semibold">{view.key === "inbox" && isEmptyFilter(local) ? "Your inbox is empty" : "Nothing here"}</p>
            <p className="mt-1 text-[14px] text-muted">{view.key === "inbox" && isEmptyFilter(local) ? "Connect email, WhatsApp, LinkedIn or Slack in Settings and your chats show up here." : "No chat matches these filters."}</p>
          </div>
        )}
      </div>
    </div>
  );

  const side = !mobile && sideId && selected ? state.chats.find((c) => c.person.id === sideId && c.person.id !== selected.person.id) : undefined;
  const open = (id: string) => {
    setSideId(null);
    setSelectedId(id);
  };
  const thread = selected ? (
    <Thread key={selected.person.id} card={selected} state={state} act={act} onBack={mobile ? () => setSelectedId(null) : undefined} focusSignal={signals.focus} labelSignal={signals.label} onOpen={open} onSide={mobile || side ? undefined : setSideId} />
  ) : (
    <div className="flex h-full flex-col items-center justify-center gap-2 text-faint">
      <ImprintMark size={22} />
      <p className="text-[14px]">Pick a chat</p>
    </div>
  );

  return mobile ? (
    selected ? <div className="fixed inset-0 z-30 flex flex-col bg-surface">{thread}</div> : <div className="h-dvh bg-surface">{listPane}</div>
  ) : (
    <div className="flex h-full min-h-0">
      {/* Side by side: two conversations of one person take the room of the list. */}
      {!side && <div className="relative h-full w-[380px] shrink-0 border-r border-line bg-surface">{listPane}</div>}
      <main className="h-full min-w-0 flex-1 bg-surface">{thread}</main>
      {side && (
        <aside className="h-full min-w-0 flex-1 border-l border-line bg-surface" data-side>
          <Thread key={side.person.id} card={side} state={state} act={act} onOpen={open} onClose={() => setSideId(null)} />
        </aside>
      )}
    </div>
  );
}

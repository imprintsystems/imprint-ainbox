import { useEffect, useMemo, useRef, useState } from "react";
import type { Channel, Payload } from "@/engine/types";
import type { CardView, Category, Snapshot } from "@/engine/view";
import type { ApiResult } from "@/lib/api";
import { Conversation, ImprintMark, type ConvActions } from "./conversation";
import { AppIcon, Avatar, channelName, Name } from "./icons";
import { rowTime } from "./time";
import { AccountChip } from "./gmail-accounts";
import { Icon, SampleTag, Spinner, type IconName } from "./ui";

export type Box = "needs" | "other" | "all" | "waiting" | "snoozed" | "archived" | "cleared" | `app:${Channel}`;
type Act = (url: string, body?: unknown, applyDelayMs?: number) => Promise<ApiResult>;
type Sort = "urgent" | "newest";

export const openLoop = (c: CardView) => !!c.loop && (c.loop.state === "ready" || c.loop.state === "needs_clarify" || c.loop.state === "prepping");
export const needsYou = (c: CardView) => openLoop(c) && (c.meta.important || !!c.loop.handoff);

export function inBox(c: CardView, box: Box) {
  const live = !c.meta.archived && !c.meta.snoozed;
  if (box === "needs") return live && needsYou(c);
  if (box === "other") return live && openLoop(c) && !needsYou(c);
  if (box === "all") return live;
  if (box === "waiting") return live && c.loop?.state === "waiting_on";
  if (box === "snoozed") return c.meta.snoozed && !c.meta.archived;
  if (box === "archived") return c.meta.archived;
  if (box === "cleared") return c.receipts.length > 0 || c.loop?.state === "handled_silent";
  return live && c.channels.includes(box.slice(4) as Channel);
}

export const BOX_TITLE: Record<string, string> = {
  needs: "Needs you",
  other: "Other",
  all: "All chats",
  waiting: "Waiting",
  snoozed: "Snoozed",
  archived: "Archived",
  cleared: "Cleared",
};

export const boxTitle = (box: Box) => (box.startsWith("app:") ? channelName(box.slice(4) as Channel) : BOX_TITLE[box]);

const CATS: [Category | "any", IconName | null, string][] = [
  ["any", null, "All"],
  ["work", "briefcase", "Work"],
  ["personal", "person", "Personal"],
  ["updates", "info", "Updates"],
];

const lastOf = (c: CardView) => c.proof[c.proof.length - 1];
const mainChannel = (c: CardView): Channel => {
  const last = [...c.proof].reverse().find((s) => s.channel !== "granola" && s.channel !== "gcal");
  return last?.channel ?? c.channels[0];
};

function preview(c: CardView) {
  const last = lastOf(c);
  const who = last.direction === "outbound" ? "You: " : last.author ? `${last.author.split(" ")[0]}: ` : "";
  return who + (last.subject && last.channel === "gmail" ? `${last.subject} · ` : "") + last.rawText.replace(/\s+/g, " ");
}

function urgency(c: CardView) {
  if (!openLoop(c)) return 9;
  if (!needsYou(c)) return 5;
  if (c.loop.state === "needs_clarify") return 0;
  return c.loop.decayAt ? 1 : 2;
}

function StatusLine({ c }: { c: CardView }) {
  const cat = c.meta.category;
  const catIcon: IconName = cat === "work" ? "briefcase" : cat === "personal" ? "person" : "info";
  if (openLoop(c)) {
    const st = c.loop.state;
    const drafted = c.artifacts.length > 0 || !!c.loop.graduationOffer || !!c.loop.offerUnlockPrompt;
    const status =
      st === "prepping" || c.loop.drafting ? (
        <span className="flex shrink-0 items-center gap-1.5 text-muted"><Spinner size={11} /> Drafting…</span>
      ) : st === "needs_clarify" ? (
        <span className="flex shrink-0 items-center gap-1 text-warn"><Icon name="info" size={12} /> One question</span>
      ) : drafted ? (
        <span className="flex shrink-0 items-center gap-1 font-medium text-good"><Icon name="check" size={12} /> Draft ready</span>
      ) : null;
    const reason = c.loop.handoff && !c.meta.important ? "You handed this off" : c.meta.reason;
    return (
      <>
        <p className="truncate text-[13px] text-muted">{preview(c)}</p>
        <div className={`flex min-w-0 items-center gap-1.5 text-[12px] ${canDraft(c) ? "pr-14" : ""}`}>
          {status}
          <span className="truncate text-faint" data-reason>{status ? "· " : ""}{reason}</span>
        </div>
      </>
    );
  }
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-[13px] text-muted">
      <Icon name={catIcon} size={13} className="shrink-0 text-faint" />
      <span className="truncate">{c.loop?.state === "waiting_on" && c.loop.waitingLabel ? c.loop.waitingLabel : preview(c)}</span>
    </div>
  );
}

export const canDraft = (c: CardView) => openLoop(c) && !needsYou(c) && c.loop.state === "ready" && !c.artifacts.length && !c.loop.drafting;

function Row({ c, now, active, onClick, onArchive, onSnooze, onDraft, showAccount }: { c: CardView; now: number; active: boolean; onClick: () => void; onArchive: () => void; onSnooze: () => void; onDraft?: () => void; showAccount?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: "nearest" });
  }, [active]);
  const unread = c.meta.unread;
  return (
    <div ref={ref} className={`group relative rounded-xl ${active ? "bg-sunk" : "hover:bg-sunk/60"}`}>
      <button onClick={onClick} className="flex w-full items-center gap-3 px-3 py-2.5 text-left" data-row={c.person.displayName}>
        <span className="relative shrink-0">
          <Avatar name={c.person.displayName} hue={c.person.hue} src={c.person.avatar} alias={c.person.alias} size={40} />
          <span className="absolute -bottom-0.5 -right-0.5 rounded-full bg-surface p-[2px]"><AppIcon app={mainChannel(c)} size={13} /></span>
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            {unread && <span className="h-2 w-2 shrink-0 rounded-full bg-unread" aria-label="Unread" />}
            <span className={`max-w-[70%] shrink-0 truncate ${unread ? "font-semibold" : "font-medium"}`}><Name name={c.person.displayName} alias={c.person.alias} /></span>
            {c.person.sample && <SampleTag />}
            {c.meta.notWatched && <span className="shrink-0 rounded-full border border-line px-1.5 text-[10.5px] text-faint" title="Not watched: no AI on this conversation" data-not-watched>no AI</span>}
            {showAccount && c.person.account && <AccountChip email={c.person.account} />}
            {openLoop(c) && c.loop.decayLabel && <span className="min-w-0 truncate text-[12px] text-warn">{c.loop.decayLabel}</span>}
            <span className="flex-1" />
            <span className={`tabular shrink-0 text-[12px] ${unread ? "text-ink" : "text-faint"} group-hover:invisible`}>{rowTime(lastOf(c).occurredAt, now)}</span>
          </div>
          <StatusLine c={c} />
        </div>
      </button>
      {onDraft && (
        <button onClick={onDraft} className="absolute bottom-2 right-3 rounded-full border border-line px-2.5 py-0.5 text-[12px] text-muted hover:bg-surface hover:text-ink" title="Draft a reply">
          Draft
        </button>
      )}
      <div className="absolute right-2 top-2 hidden gap-0.5 rounded-lg bg-surface p-0.5 shadow-sm group-hover:flex">
        {!c.meta.archived && (
          <button onClick={onSnooze} className="rounded-md p-1 text-muted hover:bg-sunk hover:text-ink" title="Snooze until tomorrow"><Icon name="clock" size={14} /></button>
        )}
        <button onClick={onArchive} className="rounded-md p-1 text-muted hover:bg-sunk hover:text-ink" title={c.meta.archived ? "Move to inbox" : "Archive"}><Icon name="archive" size={14} /></button>
      </div>
    </div>
  );
}

function Compose({ state, onPick, onClose }: { state: Snapshot; onPick: (personId: string) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const people = state.chats.filter((c) => `${c.person.displayName} ${c.person.company ?? ""}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/25 px-4 pt-[12vh]" onClick={onClose}>
      <div className="w-full max-w-[460px] overflow-hidden rounded-2xl bg-surface shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 border-b border-line px-4 py-3">
          <span className="text-[14px] text-muted">To</span>
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or company" className="flex-1 bg-transparent text-[15px] outline-none placeholder:text-faint"
            onKeyDown={(e) => { if (e.key === "Enter" && people[0]) onPick(people[0].person.id); if (e.key === "Escape") onClose(); }} />
        </div>
        <div className="max-h-[50vh] overflow-y-auto p-1.5">
          {people.map((c) => (
            <button key={c.person.id} onClick={() => onPick(c.person.id)} className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-sunk">
              <Avatar name={c.person.displayName} hue={c.person.hue} src={c.person.avatar} alias={c.person.alias} size={30} />
              <span className="flex-1 truncate"><Name name={c.person.displayName} alias={c.person.alias} />{c.person.company && <span className="text-muted"> · {c.person.company}</span>}</span>
              <span className="flex gap-1">{c.channels.filter((ch) => ch === "gmail" || ch === "whatsapp" || ch === "linkedin" || ch === "slack").map((ch) => <AppIcon key={ch} app={ch} size={13} />)}</span>
            </button>
          ))}
          {!people.length && <p className="px-3 py-4 text-[14px] text-muted">Nobody by that name yet.</p>}
        </div>
      </div>
    </div>
  );
}

export function Inbox({
  state,
  act,
  box,
  selectedId,
  setSelectedId,
  edits,
  setEdit,
  clearEdits,
  mobile,
  searchSignal,
  onMenu,
}: {
  state: Snapshot;
  act: Act;
  box: Box;
  selectedId: string | null;
  setSelectedId: (id: string | null) => void;
  edits: Record<string, Payload>;
  setEdit: (id: string, p: Payload | undefined) => void;
  clearEdits: (ids: string[]) => void;
  mobile: boolean;
  searchSignal: number;
  onMenu: () => void;
}) {
  const [cat, setCat] = useState<Category | "any">("any");
  const [sort, setSort] = useState<Sort>("urgent");
  const [query, setQuery] = useState("");
  const [compose, setCompose] = useState(false);
  const [signals, setSignals] = useState({ focus: 0, steps: 0, never: 0, handoff: 0 });
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (searchSignal) search.current?.focus();
  }, [searchSignal]);

  const inThisBox = useMemo(() => state.chats.filter((c) => inBox(c, box)), [state.chats, box]);
  // A search looks through every chat, not only this box, and through contacts without a chat (below).
  const searching = query.trim().length > 0;
  const pool = useMemo(() => (searching ? state.chats.filter((c) => inBox(c, "all") && !c.meta.archived) : inThisBox), [searching, state.chats, inThisBox]);
  const contacts = useContactSearch(query);
  const counts = Object.fromEntries(CATS.map(([k]) => [k, k === "any" ? inThisBox.length : inThisBox.filter((c) => c.meta.category === k).length]));
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    const out = pool.filter(
      (c) =>
        (cat === "any" || c.meta.category === cat) &&
        (!q || [c.person.displayName, c.person.company ?? "", ...c.proof.map((s) => `${s.author ?? ""} ${s.subject ?? ""} ${s.rawText}`)].join(" ").toLowerCase().includes(q)),
    );
    const t = (c: CardView) => lastOf(c).occurredAt;
    return out.sort((a, b) => (sort === "urgent" ? urgency(a) - urgency(b) || (a.loop?.decayAt ?? Infinity) - (b.loop?.decayAt ?? Infinity) : 0) || t(b) - t(a));
  }, [pool, cat, query, sort]);

  const selected = state.chats.find((c) => c.person.id === selectedId) ?? (mobile ? undefined : list[0]);
  const multiGmail = (state.gmail.accounts?.length ?? 0) > 1;
  const idx = selected ? list.indexOf(selected) : -1;

  useEffect(() => {
    if (selected?.meta.unread) void act(`/api/people/${selected.person.id}/read`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.person.id, selected?.meta.unread]);

  useEffect(() => {
    if (mobile) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        search.current?.focus();
        return;
      }
      if (t.tagName === "TEXTAREA" || t.tagName === "INPUT" || e.metaKey || e.ctrlKey) {
        if (e.key === "Escape") t.blur();
        return;
      }
      if (e.key === "j" && idx < list.length - 1) setSelectedId(list[idx + 1].person.id);
      if (e.key === "k" && idx > 0) setSelectedId(list[idx - 1].person.id);
      if (e.key === "c") {
        e.preventDefault();
        setCompose(true);
      }
      if (e.key === "e" && selected) void act(`/api/people/${selected.person.id}/${selected.meta.archived ? "unarchive" : "archive"}`);
      if (e.key === "h" && selected) void act(`/api/people/${selected.person.id}/snooze`);
      if (e.key === "r") {
        e.preventDefault();
        setSignals((s) => ({ ...s, focus: s.focus + 1 }));
      }
      if (e.key === "p") setSignals((s) => ({ ...s, steps: s.steps + 1 }));
      if (e.key === "n") setSignals((s) => ({ ...s, never: s.never + 1 }));
      if (e.key === "i") {
        e.preventDefault();
        setSignals((s) => ({ ...s, handoff: s.handoff + 1 }));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [list, idx, mobile, selected, act, setSelectedId]);

  const actions = (c: CardView): ConvActions => ({
    approve: async (finals, skip) => {
      if (!c.loop) return false;
      const res = await act(`/api/loops/${c.loop.id}/approve`, { finals, skip }, 700);
      if (!res.error) clearEdits(c.artifacts.map((a) => a.id));
      return !res.error;
    },
    post: async (action, body) => {
      if (!c.loop) return null;
      const res = await act(`/api/loops/${c.loop.id}/${action}`, body);
      return { payload: res.payload, error: res.error };
    },
    person: async (action, body) => {
      const res = await act(`/api/people/${c.person.id}/${action}`, body, action === "send" ? 400 : 0);
      return !res.error;
    },
    receipt: async (id, action) => {
      await act(`/api/receipts/${id}/${action}`);
    },
  });

  const header = (
    <div className="px-3 pb-2 pt-3">
      <div className="flex items-center gap-2 px-1">
        {mobile && <button onClick={onMenu} className="-ml-1 rounded-lg p-1.5 text-muted" aria-label="Menu"><Icon name="menu" size={18} /></button>}
        <h1 className="flex-1 text-[17px] font-semibold tracking-[-0.01em]">
          {(box === "needs" || box === "other") && <span className="tabular mr-1.5">{inThisBox.length}</span>}
          {boxTitle(box)}
        </h1>
        <button onClick={() => setSort(sort === "urgent" ? "newest" : "urgent")} className="flex items-center gap-1 rounded-lg px-2 py-1 text-[13px] text-muted hover:bg-sunk hover:text-ink">
          {sort === "urgent" ? "Urgent" : "Newest"} <Icon name="chevron" size={13} />
        </button>
        <button
          onClick={() => inThisBox.filter((c) => c.meta.unread).forEach((c) => void act(`/api/people/${c.person.id}/read`))}
          className="rounded-lg p-1.5 text-muted hover:bg-sunk hover:text-ink"
          title="Mark all read"
        >
          <Icon name="checks" size={16} />
        </button>
        <button onClick={() => setCompose(true)} className="rounded-lg p-1.5 text-muted hover:bg-sunk hover:text-ink" title="New message (C)">
          <Icon name="pencil" size={16} />
        </button>
      </div>
      <div className="mt-2.5 flex items-center gap-2 rounded-xl bg-sunk px-3 py-1.5">
        <Icon name="search" size={15} className="text-faint" />
        <input ref={search} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search people and messages" className="min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-faint" />
        {!mobile && <span className="text-[11px] text-faint">⌘K</span>}
      </div>
      <div className="mt-2.5 grid grid-cols-4 gap-1 rounded-xl bg-sunk p-1">
        {CATS.map(([k, icon, label]) => (
          <button key={k} onClick={() => setCat(k)} title={label} className={`flex items-center justify-center gap-1.5 rounded-lg py-1 text-[13px] ${cat === k ? "bg-ink text-ground" : "text-muted hover:text-ink"}`}>
            {icon ? <Icon name={icon} size={14} /> : <span>All</span>}
            <span className="tabular">{counts[k]}</span>
          </button>
        ))}
      </div>
    </div>
  );

  const listPane = (
    <div className="flex h-full min-h-0 flex-col">
      {header}
      <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-4">
        {list.map((c) => (
          <Row
            key={c.person.id}
            c={c}
            now={state.now}
            active={!mobile && c === selected}
            showAccount={multiGmail}
            onClick={() => setSelectedId(c.person.id)}
            onArchive={() => act(`/api/people/${c.person.id}/${c.meta.archived ? "unarchive" : "archive"}`)}
            onSnooze={() => act(`/api/people/${c.person.id}/snooze`)}
            onDraft={canDraft(c) ? () => act(`/api/people/${c.person.id}/draft`) : undefined}
          />
        ))}
        {searching && contacts.filter((k) => !list.some((c) => c.person.id === k.personId)).length > 0 && (
          <div className="pt-3" data-contacts>
            <div className="px-3 pb-1 text-[12px] font-medium text-faint">Contacts</div>
            {contacts.filter((k) => !list.some((c) => c.person.id === k.personId)).map((k) => (
              <button
                key={`${k.network}-${k.id}`}
                data-contact={k.name}
                onClick={async () => {
                  if (k.personId) return setSelectedId(k.personId);
                  const r = (await act("/api/contacts/start", { network: k.network, id: k.id, name: k.name })) as ApiResult & { personId?: string };
                  if (r.personId) setSelectedId(r.personId);
                }}
                className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-sunk"
              >
                <AppIcon app={k.network} size={16} />
                <span className="min-w-0 flex-1 truncate text-[14px]">{k.name}</span>
                <span className="min-w-0 max-w-[45%] shrink truncate text-right text-[12px] text-faint">{k.personId ? "Open chat" : k.detail ? `${k.detail} · New chat` : "New chat"}</span>
              </button>
            ))}
          </div>
        )}
        {!list.length && !contacts.length && (
          <div className="px-6 pt-20 text-center">
            <p className="text-[16px] font-semibold">{box === "needs" && !query && cat === "any" ? "Nothing important waiting" : "Nothing here"}</p>
            <p className="mt-1 text-[14px] text-muted">
              {box === "needs" && !query && cat === "any"
                ? "Imprint drafts replies for the people who matter and shows them here."
                : box === "other" && !query && cat === "any"
                  ? "Chats that don't need you right now land here, without drafts."
                  : "Try another filter."}
            </p>
          </div>
        )}
      </div>
    </div>
  );

  const conv = selected ? (
    <Conversation
      key={selected.person.id}
      card={selected}
      now={state.now}
      edits={edits}
      setEdit={setEdit}
      actions={actions(selected)}
      showAccount={multiGmail}
      testMode={state.setup.testMode}
      onOpenPerson={setSelectedId}
      sendPending={(state.gmailSends ?? []).some((s) => s.personId === selected.person.id && (s.state === "pending" || s.state === "sending"))}
      labelsOn={!!state.gmail.accounts?.find((a) => a.email === selected.person.account)?.labels?.on}
      sendBack={(() => {
        const s = (state.gmailSends ?? []).find((x) => x.personId === selected.person.id && !x.loopId && x.body && (x.state === "cancelled" || x.state === "failed"));
        return s?.body ? { id: s.id, body: s.body } : undefined;
      })()}
      onBack={mobile ? () => setSelectedId(null) : undefined}
      focusSignal={signals.focus}
      stepsSignal={signals.steps}
      neverSignal={signals.never}
      handoffSignal={signals.handoff}
    />
  ) : (
    <div className="flex h-full flex-col items-center justify-center gap-2 text-faint">
      <ImprintMark size={22} />
      <p className="text-[14px]">Pick a chat</p>
    </div>
  );

  return (
    <>
      {mobile ? (
        selected ? <div className="fixed inset-0 z-30 flex flex-col bg-surface">{conv}</div> : <div className="h-dvh bg-surface">{listPane}</div>
      ) : (
        <div className="flex h-full min-h-0">
          <div className="h-full w-[360px] shrink-0 border-r border-line bg-surface">{listPane}</div>
          <main className="h-full min-w-0 flex-1 bg-surface">{conv}</main>
        </div>
      )}
      {compose && (
        <Compose
          state={state}
          onClose={() => setCompose(false)}
          onPick={(id) => {
            setCompose(false);
            setSelectedId(id);
            requestAnimationFrame(() => setSignals((s) => ({ ...s, focus: s.focus + 1 })));
          }}
        />
      )}
    </>
  );
}

interface ContactHit {
  network: "whatsapp" | "linkedin";
  id: string;
  name: string;
  detail?: string;
  personId?: string;
}

/** Contacts and LinkedIn connections matching the search (debounced). */
function useContactSearch(query: string): ContactHit[] {
  const [hits, setHits] = useState<ContactHit[]>([]);
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) return setHits([]);
    let live = true;
    const t = setTimeout(async () => {
      const r = await fetch(`/api/contacts/search?q=${encodeURIComponent(q)}`, { cache: "no-store" }).catch(() => null);
      if (live && r?.ok) setHits(((await r.json()) as { contacts: ContactHit[] }).contacts ?? []);
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query]);
  return hits;
}

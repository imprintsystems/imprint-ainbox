// Emoji: the picker (the reply box, and "more" under a message's reactions), the quick reactions shown on a
// message, and the reactions under it. The emoji list (unicode-emoji-json) loads the first time a picker
// opens, from the inbox itself: nothing is fetched from anywhere else.
import { useEffect, useMemo, useRef, useState } from "react";
import type { Reaction } from "@/engine/types";
import { Icon } from "./ui";

interface EmojiInfo {
  emoji: string;
  name: string;
  slug: string;
  emoji_version: string;
}
interface Group {
  name: string;
  slug: string;
  emojis: EmojiInfo[];
}

/** The same emoji with or without the emoji-style mark (WhatsApp sends "👍️", pickers "👍"). */
const plain = (e: string) => e.replace(/\uFE0F/g, "");

/** WhatsApp's own quick reactions. */
export const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];

// Emoji newer than 15.1 don't show on many phones and computers yet: left out.
const NEWEST = 15.1;
let loading: Promise<Group[]> | null = null;
const loadGroups = () =>
  (loading ??= import("unicode-emoji-json/data-by-group.json").then((m) =>
    (m.default as unknown as Group[]).filter((g) => g.slug !== "component").map((g) => ({ ...g, emojis: g.emojis.filter((e) => Number(e.emoji_version) <= NEWEST) })),
  ));

const RECENT_KEY = "imprint.recentEmoji";
function recentEmoji(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]") as string[];
  } catch {
    return [];
  }
}
function remember(emoji: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([emoji, ...recentEmoji().filter((e) => e !== emoji)].slice(0, 24)));
  } catch {
    // Private window or storage off: no recent row, nothing else changes.
  }
}

/** Closes on Escape and on a click outside `ref`. */
function useDismiss(ref: React.RefObject<HTMLElement | null>, onClose: () => void) {
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key, true);
    };
  }, [ref, onClose]);
}

/** Search and categories; `onPick` gets the emoji. Placed by the caller (`className`: absolute position). */
export function EmojiPicker({ onPick, onClose, className = "" }: { onPick: (emoji: string) => void; onClose: () => void; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [q, setQ] = useState("");
  const recent = useMemo(recentEmoji, []);
  const [tab, setTab] = useState(recent.length ? -1 : 0);
  useDismiss(ref, onClose);
  useEffect(() => void loadGroups().then(setGroups), []);

  const query = q.trim().toLowerCase();
  const found = useMemo(() => (query && groups ? groups.flatMap((g) => g.emojis).filter((e) => e.name.includes(query) || e.slug.includes(query.replace(/\s+/g, "_"))).slice(0, 160) : null), [query, groups]);
  const shown: string[] = found ? found.map((e) => e.emoji) : tab === -1 ? recent : (groups?.[tab]?.emojis.map((e) => e.emoji) ?? []);
  const names = useMemo(() => new Map(groups?.flatMap((g) => g.emojis.map((e) => [e.emoji, e.name] as const))), [groups]);
  const pick = (e: string) => {
    remember(e);
    onPick(e);
  };

  return (
    <div ref={ref} className={`z-40 w-[304px] rounded-2xl border border-line bg-surface p-2 shadow-xl ${className}`} data-emoji-picker>
      <input
        autoFocus
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && shown[0]) {
            e.preventDefault();
            pick(shown[0]);
          }
        }}
        placeholder="Search emoji"
        className="w-full rounded-lg bg-sunk px-2.5 py-1.5 text-[13px] text-ink outline-none placeholder:text-faint"
      />
      {!query && (
        <div className="mt-1.5 flex gap-0.5 overflow-x-auto">
          {recent.length > 0 && (
            <button onClick={() => setTab(-1)} className={`shrink-0 rounded-md p-1 ${tab === -1 ? "bg-sunk text-ink" : "text-faint hover:text-ink"}`} title="Recent" aria-label="Recent">
              <Icon name="clock" size={16} />
            </button>
          )}
          {groups?.map((g, i) => (
            <button key={g.slug} onClick={() => setTab(i)} className={`shrink-0 rounded-md px-1 py-0.5 text-[16px] ${tab === i ? "bg-sunk" : "opacity-60 grayscale hover:opacity-100 hover:grayscale-0"}`} title={g.name} aria-label={g.name}>
              {g.emojis[0]?.emoji}
            </button>
          ))}
        </div>
      )}
      <div className="mt-1.5 grid h-[208px] grid-cols-8 content-start overflow-y-auto">
        {!groups && <span className="col-span-8 px-1 py-2 text-[12px] text-faint">Loading…</span>}
        {groups && query && !shown.length && <span className="col-span-8 px-1 py-2 text-[12px] text-faint">No emoji for “{q}”</span>}
        {shown.map((e) => (
          <button key={e} onClick={() => pick(e)} className="flex h-9 items-center justify-center rounded-lg text-[22px] hover:bg-sunk" title={names.get(e)} data-emoji={e}>
            {e}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The quick reactions over a message, and "+" for every emoji. `current`: the owner's reaction now. */
export function ReactionPicker({ current, onPick, onClose, className = "" }: { current?: string; onPick: (emoji: string) => void; onClose: () => void; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  useDismiss(ref, more ? () => {} : onClose);
  if (more) return <EmojiPicker className={className} onClose={onClose} onPick={(e) => (onPick(e), onClose())} />;
  return (
    <div ref={ref} className={`z-40 flex items-center gap-0.5 rounded-full border border-line bg-surface p-1 shadow-lg ${className}`} data-reaction-picker>
      {QUICK_REACTIONS.map((e) => (
        <button key={e} onClick={() => (onPick(e), onClose())} className={`flex h-8 w-8 items-center justify-center rounded-full text-[19px] transition-transform hover:scale-125 ${current && plain(current) === plain(e) ? "bg-sunk" : ""}`} data-react={e}>
          {e}
        </button>
      ))}
      <button onClick={() => setMore(true)} className="flex h-8 w-8 items-center justify-center rounded-full text-muted hover:bg-sunk hover:text-ink" title="More emoji" aria-label="More emoji">
        <Icon name="plus" size={15} />
      </button>
    </div>
  );
}

/** The reactions under a message, one chip per emoji. With `onPick`, a chip adds that emoji (or takes the owner's back). */
export function Reactions({ reactions, onPick, mine }: { reactions: Reaction[]; onPick?: (emoji: string) => void; mine: boolean }) {
  const chips = new Map<string, { key: string; own: boolean; names: string[] }>();
  for (const r of reactions) {
    const c = chips.get(plain(r.key)) ?? { key: r.key, own: false, names: [] };
    if (r.own) c.own = true;
    c.names.push(r.own ? "You" : (r.author ?? "Someone"));
    chips.set(plain(r.key), c);
  }
  if (!chips.size) return null;
  return (
    <div className={`relative z-10 -mt-1.5 flex flex-wrap gap-1 px-2 ${mine ? "justify-end" : ""}`} data-reactions>
      {[...chips.values()].map(({ key, ...c }) => (
        <button
          key={key}
          onClick={onPick ? () => onPick(key) : undefined}
          disabled={!onPick}
          title={`${c.names.join(", ")}${onPick ? (c.own ? " · click to take yours back" : " · click to react too") : ""}`}
          className={`flex items-center gap-1 rounded-full border px-1.5 py-[3px] text-[13px] leading-none disabled:cursor-default ${c.own ? "border-accent bg-accent/15" : "border-line bg-surface"}`}
          data-reaction={key}
        >
          <span>{key}</span>
          {c.names.length > 1 && <span className="text-[11px] text-muted">{c.names.length}</span>}
        </button>
      ))}
    </div>
  );
}

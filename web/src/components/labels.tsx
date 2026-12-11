// Gmail labels on mail in the app: the owner's own, and Imprint's (marked "auto"). Tap a chip to
// remove it, "+ Label" to add one; both are corrections the labeller learns from. Shown in the app only
// (writing them to Gmail is a later step). On a phone the picker is a bottom sheet.
//
// Below: Imprint's own labels on a whole chat (inbox v1): the chips and the menu that puts labels on a
// chat (L), creates and renames them.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ShownLabel } from "@/db/labels-db";
import type { LabelView } from "@/engine/labels";
import type { Snapshot } from "@/engine/view";
import { Icon } from "./ui";

type Labels = { labels: Record<string, ShownLabel[]>; all: { id: string; name: string }[] };

/** The labels of these messages in one account, fetched on demand (not in /api/state). */
export function useLabels(account: string | undefined, ids: string[], on: boolean) {
  const [data, setData] = useState<Labels>({ labels: {}, all: [] });
  const key = ids.join(",");
  const load = useCallback(async () => {
    if (!on || !account || !key) return;
    const res = await fetch(`/api/gmail/labels?account=${encodeURIComponent(account)}&ids=${encodeURIComponent(key)}`, { cache: "no-store" }).catch(() => null);
    if (res?.ok) setData((await res.json()) as Labels);
  }, [account, key, on]);
  useEffect(() => {
    void load();
  }, [load]);
  const change = async (messageId: string, labelId: string, present: boolean) => {
    if (!account) return;
    const res = await fetch("/api/gmail/label", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ account, messageId, labelId, present }) }).catch(() => null);
    if (res?.ok) {
      const body = (await res.json()) as { labels: Record<string, ShownLabel[]> };
      setData((d) => ({ ...d, labels: { ...d.labels, ...body.labels } }));
    }
  };
  return { ...data, change };
}

/** quiet: "+ Label" shows only while the pointer is on the mail (inside a group/mail element), or while picking. */
export function LabelChips({ id, shown, all, change, mine, mobile, quiet }: { id: string; shown: ShownLabel[]; all: { id: string; name: string }[]; change: (id: string, labelId: string, present: boolean) => void; mine?: boolean; mobile?: boolean; quiet?: boolean }) {
  const [menu, setMenu] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  if (!all.length) return null;
  const free = all.filter((l) => !shown.some((s) => s.id === l.id));
  const picker = (
    <div className="max-h-[50vh] overflow-y-auto py-1">
      {free.map((l) => (
        <button
          key={l.id}
          onClick={() => {
            change(id, l.id, true);
            setPicking(false);
          }}
          className="block w-full truncate px-4 py-2.5 text-left text-[14px] hover:bg-sunk"
        >
          {l.name}
        </button>
      ))}
      {!free.length && <p className="px-4 py-2.5 text-[13px] text-faint">All your labels are on this mail.</p>}
    </div>
  );
  return (
    <div className={`relative flex flex-wrap items-center gap-1 px-1 ${mine ? "justify-end" : ""} ${quiet && !shown.length && !picking ? "h-0" : "mt-1"}`} data-labels={id}>
      {shown.map((l) => (
        <span key={l.id} className="relative">
          <button
            onClick={() => setMenu(menu === l.id ? null : l.id)}
            className={`rounded-full px-2 py-1 text-[11px] ${l.auto ? "border border-dashed border-line text-muted" : "bg-sunk text-ink/80"}`}
            title={l.auto ? "Labelled by Imprint. Tap to remove." : "Tap to remove"}
            data-label={l.name}
          >
            {l.name}
            {l.auto && <span className="ml-1 text-faint">auto</span>}
          </button>
          {menu === l.id && (
            <button
              onClick={() => {
                change(id, l.id, false);
                setMenu(null);
              }}
              className="absolute left-0 top-full z-20 mt-1 whitespace-nowrap rounded-lg bg-surface px-3 py-2 text-[13px] text-ink shadow-lg"
            >
              Remove “{l.name}”
            </button>
          )}
        </span>
      ))}
      <button onClick={() => setPicking(!picking)} className={`rounded-full px-2 py-1 text-[11px] text-faint hover:text-ink ${quiet && !picking ? "opacity-0 focus:opacity-100 group-hover/mail:opacity-100" : ""}`} aria-label="Add a label">
        + Label
      </button>
      {picking &&
        (mobile ? (
          <div className="fixed inset-0 z-50 flex items-end bg-black/30" onClick={() => setPicking(false)}>
            <div className="w-full rounded-t-2xl bg-ground pb-[env(safe-area-inset-bottom)] shadow-2xl" onClick={(e) => e.stopPropagation()}>
              <p className="px-4 pb-1 pt-3 text-[13px] text-muted">Add a label</p>
              {picker}
            </div>
          </div>
        ) : (
          <div className={`absolute top-full z-20 mt-1 w-56 rounded-xl bg-surface shadow-lg ${mine ? "right-0" : "left-0"}`}>{picker}</div>
        ))}
    </div>
  );
}

export function labelName(state: Snapshot, id: string) {
  return state.labels.find((l) => l.id === id)?.name ?? id;
}

export function LabelChip({ name, onRemove }: { name: string; onRemove?: () => void }) {
  return (
    <span className="inline-flex h-[18px] max-w-[140px] shrink-0 items-center gap-1 rounded-[5px] bg-ink/[0.07] px-1.5 text-[11px] leading-none text-muted" data-chip={name}>
      <span className="truncate">{name}</span>
      {onRemove && (
        <button onClick={onRemove} className="-mr-0.5 text-faint hover:text-ink" aria-label={`Remove ${name}`}>
          <Icon name="close" size={10} />
        </button>
      )}
    </span>
  );
}

/** Check labels on or off for one chat; type to find or make one. */
export function LabelMenu({ state, on, onToggle, onCreate, onClose, className = "" }: { state: Snapshot; on: string[]; onToggle: (id: string, on: boolean) => void; onCreate: (name: string) => Promise<void>; onClose: () => void; className?: string }) {
  const [q, setQ] = useState("");
  const [i, setI] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const shown = state.labels.filter((l) => l.name.toLowerCase().includes(q.trim().toLowerCase()));
  const canCreate = !!q.trim() && !state.labels.some((l) => l.name.toLowerCase() === q.trim().toLowerCase());
  useEffect(() => {
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && onClose();
    window.addEventListener("mousedown", away);
    return () => window.removeEventListener("mousedown", away);
  }, [onClose]);
  const pick = (l: LabelView) => onToggle(l.id, !on.includes(l.id));
  return (
    <div ref={box} className={`z-40 w-60 overflow-hidden rounded-xl border border-line bg-raised p-1 shadow-xl ${className}`} data-label-menu>
      <input
        autoFocus
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setI(0);
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") onClose();
          if (e.key === "ArrowDown") setI((x) => Math.min(x + 1, shown.length - 1 + (canCreate ? 1 : 0)));
          if (e.key === "ArrowUp") setI((x) => Math.max(x - 1, 0));
          if (e.key === "Enter") {
            e.preventDefault();
            if (shown[i]) pick(shown[i]);
            else if (canCreate) void onCreate(q.trim()).then(() => setQ(""));
          }
        }}
        placeholder="Label as…"
        className="w-full bg-transparent px-2.5 py-1.5 text-[14px] outline-none placeholder:text-faint"
      />
      <div className="max-h-64 overflow-y-auto border-t border-line/70 pt-1">
        {shown.map((l, k) => (
          <button key={l.id} onClick={() => pick(l)} onMouseEnter={() => setI(k)} className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[14px] ${i === k ? "bg-sunk" : ""}`} data-label-option={l.name}>
            <span className={`flex h-3.5 w-3.5 items-center justify-center rounded-[4px] border ${on.includes(l.id) ? "border-ink bg-ink text-ground" : "border-faint/60"}`}>{on.includes(l.id) && <Icon name="check" size={10} />}</span>
            <span className="flex-1 truncate">{l.name}</span>
          </button>
        ))}
        {canCreate && (
          <button onClick={() => void onCreate(q.trim()).then(() => setQ(""))} onMouseEnter={() => setI(shown.length)} className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[14px] text-muted ${i === shown.length ? "bg-sunk" : ""}`}>
            <Icon name="plus" size={13} /> New label “{q.trim()}”
          </button>
        )}
      </div>
    </div>
  );
}

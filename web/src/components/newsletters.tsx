// Newsletters: the bulk mail the Gmail import set aside (mailing lists, promotions, automatic and
// no-reply mail), one row per sender, read-only. Fetched on demand (GET /api/gmail/newsletters and
// /api/gmail/newsletter), never part of /api/state. Computer: list and mails side by side; phone: one
// at a time with a back arrow, like chats.
import { useCallback, useEffect, useState } from "react";
import type { MailItem, NewsletterSender } from "@/db/gmail-db";
import { AccountChip } from "./gmail-accounts";
import { Avatar } from "./icons";
import { LabelChips, useLabels } from "./labels";
import { Icon } from "./ui";
import { Linkify } from "./linkify";

const PAGE = 30;

function when(at: number) {
  const d = new Date(at);
  const today = new Date();
  return d.toDateString() === today.toDateString()
    ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString([], { day: "numeric", month: "short", ...(d.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}) });
}

async function getJson<T>(url: string): Promise<T | null> {
  const res = await fetch(url, { cache: "no-store" }).catch(() => null);
  return res?.ok ? ((await res.json()) as T) : null;
}

const keyOf = (s: NewsletterSender) => `${s.account} ${s.email}`;

function SenderMail({ sender, onBack, labelsOn }: { sender: NewsletterSender; onBack?: () => void; labelsOn: boolean }) {
  const [items, setItems] = useState<MailItem[]>([]);
  const [more, setMore] = useState(true);
  const [open, setOpen] = useState<string | null>(null);
  const load = useCallback(
    async (before?: number) => {
      const q = new URLSearchParams({ account: sender.account, from: sender.email, ...(before ? { before: String(before) } : {}) });
      const r = await getJson<{ messages: MailItem[] }>(`/api/gmail/newsletter?${q}`);
      const got = r?.messages ?? [];
      setItems((prev) => (before ? [...prev, ...got] : got));
      setMore(got.length === PAGE);
    },
    [sender.account, sender.email],
  );
  useEffect(() => {
    setItems([]);
    void load();
  }, [load]);
  const labels = useLabels(sender.account, items.map((m) => m.id), labelsOn);
  return (
    <section className="flex h-full min-h-0 flex-col" data-newsletter={sender.email}>
      <header className="flex items-center gap-3 border-b border-line/60 px-5 py-3">
        {onBack && <button onClick={onBack} className="-ml-1 mr-1 text-[22px] leading-none text-muted" aria-label="Back">‹</button>}
        <Avatar name={sender.name ?? sender.email} hue={210} size={36} />
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold">{sender.name ?? sender.email}</div>
          <div className="truncate text-[13px] text-muted">{sender.email} · {sender.reason}</div>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 md:px-5">
        {items.map((m) => (
          <div
            key={m.id}
            role="button"
            tabIndex={0}
            onClick={() => setOpen(open === m.id ? null : m.id)}
            onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && setOpen(open === m.id ? null : m.id)}
            className="mb-2 block w-full cursor-pointer rounded-2xl bg-sunk/60 px-4 py-3 text-left"
          >
            <div className="flex items-baseline gap-2">
              <span className="min-w-0 flex-1 truncate font-medium">{m.subject || "(no subject)"}</span>
              <span className="tabular shrink-0 text-[12px] text-faint">{when(m.at)}</span>
            </div>
            <div className={`mt-1 whitespace-pre-line text-[14px] text-muted ${open === m.id ? "" : "line-clamp-2"}`}>{open === m.id ? <Linkify text={m.text} /> : m.snippet || m.text}</div>
            {labelsOn && (
              <div onClick={(e) => e.stopPropagation()}>
                <LabelChips id={m.id} shown={labels.labels[m.id] ?? []} all={labels.all} change={(i, l, p) => void labels.change(i, l, p)} mobile={!!onBack} />
              </div>
            )}
          </div>
        ))}
        {more && items.length > 0 && (
          <button onClick={() => void load(items[items.length - 1].at)} className="mt-1 w-full rounded-full bg-sunk py-2.5 text-[14px] text-muted hover:text-ink">
            Load more
          </button>
        )}
        {!items.length && <p className="py-6 text-center text-[14px] text-faint">Nothing here.</p>}
      </div>
    </section>
  );
}

export function Newsletters({ mobile, onMenu, showAccount, labelsOn }: { mobile: boolean; onMenu?: () => void; showAccount: boolean; labelsOn: (account: string) => boolean }) {
  const [senders, setSenders] = useState<NewsletterSender[] | null>(null);
  const [more, setMore] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const load = useCallback(async (before?: number) => {
    const r = await getJson<{ senders: NewsletterSender[] }>(`/api/gmail/newsletters${before ? `?before=${before}` : ""}`);
    const got = r?.senders ?? [];
    setSenders((prev) => (before ? [...(prev ?? []), ...got] : got));
    setMore(got.length === PAGE);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const current = senders?.find((s) => keyOf(s) === selected) ?? (mobile ? undefined : senders?.[0]);
  const list = (
    <section className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 px-4 pb-2 pt-4">
        {onMenu && <button onClick={onMenu} className="-ml-1 rounded-lg p-1.5 text-muted" aria-label="Menu"><Icon name="menu" size={18} /></button>}
        <h1 className="text-[20px] font-semibold tracking-[-0.02em]">Newsletters</h1>
      </div>
      <p className="px-4 pb-2 text-[13px] text-muted">Mailing lists, promotions and automatic mail, kept out of your chats.</p>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {senders?.map((s) => (
          <button
            key={keyOf(s)}
            onClick={() => setSelected(keyOf(s))}
            className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left ${!mobile && current && keyOf(current) === keyOf(s) ? "bg-sunk" : "hover:bg-sunk/60"}`}
            data-sender={s.email}
          >
            <Avatar name={s.name ?? s.email} hue={210} size={40} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="min-w-0 truncate font-medium">{s.name ?? s.email}</span>
                {showAccount && <AccountChip email={s.account} />}
                <span className="flex-1" />
                <span className="tabular shrink-0 text-[12px] text-faint">{when(s.lastAt)}</span>
              </div>
              <div className="flex items-center gap-2 text-[13px] text-muted">
                <span className="min-w-0 flex-1 truncate">{s.subject || "(no subject)"}</span>
                {s.count > 1 && <span className="tabular shrink-0 text-faint">{s.count}</span>}
              </div>
            </div>
          </button>
        ))}
        {more && senders && (
          <button onClick={() => void load(senders[senders.length - 1].lastAt)} className="mx-1 mt-1 w-[calc(100%-0.5rem)] rounded-full bg-sunk py-2.5 text-[14px] text-muted hover:text-ink">
            Load more
          </button>
        )}
        {senders && !senders.length && <p className="px-3 py-6 text-[14px] text-faint">No newsletters yet. They appear here as your mail is imported.</p>}
        {!senders && <p className="px-3 py-6 text-[14px] text-faint">Loading…</p>}
      </div>
    </section>
  );

  if (mobile) return current ? <SenderMail sender={current} onBack={() => setSelected(null)} labelsOn={labelsOn(current.account)} /> : list;
  return (
    <div className="flex h-full">
      <div className="w-[360px] shrink-0 border-r border-line/60">{list}</div>
      <div className="min-w-0 flex-1">{current ? <SenderMail key={keyOf(current)} sender={current} labelsOn={labelsOn(current.account)} /> : <div className="flex h-full items-center justify-center text-[14px] text-faint">Pick a sender</div>}</div>
    </div>
  );
}

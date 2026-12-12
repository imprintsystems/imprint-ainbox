// The Gmail side of a conversation, shared by the v1 thread and the full product's conversation:
// "Show earlier mail" (older than what the engine keeps, loaded on demand from the imported mailbox),
// the thin divider where the email thread changes, and the owner's Gmail labels under each mail.
import { useLayoutEffect, useRef, useState } from "react";
import type { MailItem } from "@/db/gmail-db";
import type { Signal } from "@/engine/types";
import type { CardView, Snapshot } from "@/engine/view";
import { threadTitle, threadTopic } from "@/lib/thread";
import { LabelChips, useLabels } from "./labels";

export type MailRow = { sig: Signal; old: boolean };

/** Gmail labels are shown for this person's account once the owner allowed labels on it. */
export function labelsOnFor(state: Snapshot, account: string | undefined) {
  return !!state.gmail.accounts?.find((a) => a.email === account)?.labels?.on;
}

export function useMail(card: CardView, scroller: React.RefObject<HTMLDivElement | null>, labelsOn: boolean) {
  const { person } = card;
  const [earlier, setEarlier] = useState<MailItem[]>([]);
  const [more, setMore] = useState(true);
  const [busy, setBusy] = useState(false);
  const keepBottom = useRef<number | null>(null);
  const hasMail = !!person.account && card.proof.some((s) => s.channel === "gmail");
  const loadEarlier = async () => {
    if (busy) return;
    setBusy(true);
    const oldest = Math.min(earlier[0]?.at ?? Infinity, card.proof[0]?.occurredAt ?? Date.now());
    const res = await fetch(`/api/gmail/earlier?personId=${encodeURIComponent(person.id)}&before=${oldest}`, { cache: "no-store" }).catch(() => null);
    const got = res?.ok ? ((await res.json()) as { messages: MailItem[] }).messages : [];
    keepBottom.current = scroller.current ? scroller.current.scrollHeight - scroller.current.scrollTop : null;
    setEarlier((prev) => [...[...got].reverse(), ...prev]);
    setMore(got.length === 30);
    setBusy(false);
  };
  useLayoutEffect(() => {
    // Older mail goes on top: keep what the reader was looking at in place.
    if (keepBottom.current !== null && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight - keepBottom.current;
    keepBottom.current = null;
  }, [earlier.length, scroller]);
  const rows: MailRow[] = [
    ...earlier.map((m) => ({ sig: { id: `old-${m.id}`, personId: person.id, channel: "gmail", direction: m.direction, externalId: `gmail-${m.id}`, occurredAt: m.at, rawText: m.text, subject: m.subject, media: m.media, mediaText: m.mediaText } as Signal, old: true })),
    ...card.proof.map((sig) => ({ sig, old: false })),
  ];
  const mailIds = rows.filter((r) => r.sig.channel === "gmail" && r.sig.externalId.startsWith("gmail-")).map((r) => r.sig.externalId.slice(6));
  const labels = useLabels(person.account, mailIds, labelsOn);

  /** The "Show earlier mail" button, while there is more. */
  const earlierButton =
    hasMail && more ? (
      <button onClick={() => void loadEarlier()} disabled={busy} className="mx-auto mt-3 block w-full max-w-[320px] rounded-full bg-sunk py-2.5 text-[13px] text-muted hover:text-ink disabled:opacity-50" data-earlier>
        {busy ? "Loading…" : "Show earlier mail"}
      </button>
    ) : null;

  /** The labels under one mail; quiet: "+ Label" only shows while the pointer is on that mail. */
  const labelsUnder = (sig: Signal, opts: { mobile?: boolean; quiet?: boolean } = {}) =>
    labelsOn && sig.channel === "gmail" && sig.externalId.startsWith("gmail-") ? (
      <LabelChips id={sig.externalId.slice(6)} shown={labels.labels[sig.externalId.slice(6)] ?? []} all={labels.all} change={(i, l, p) => void labels.change(i, l, p)} mine={sig.direction === "outbound"} mobile={opts.mobile} quiet={opts.quiet && !opts.mobile} />
    ) : undefined;

  return { rows, earlierButton, labelsUnder };
}

/** Walks the rows once: says where the email thread changes (subject without Re:/Fwd:). */
export function threadDividers() {
  let last: string | null = null;
  return (sig: Signal) => {
    const topic = sig.channel === "gmail" ? threadTopic(sig.subject) : null;
    const isNew = topic !== null && topic !== last;
    if (topic !== null) last = topic;
    return isNew ? <ThreadDivider topic={topic!} subject={sig.subject} /> : null;
  };
}

function ThreadDivider({ topic, subject }: { topic: string; subject?: string }) {
  return (
    <div className="my-2 flex items-center gap-2 text-[12px] text-faint" data-mail-thread={topic}>
      <span className="h-px flex-1 bg-line" />
      <span className="max-w-[70%] truncate">{threadTitle(subject)}</span>
      <span className="h-px flex-1 bg-line" />
    </div>
  );
}

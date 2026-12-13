// The v1 conversation: messages, the chat's labels, and the reply box with its button (also the
// Option key while the box has focus): Draft reply, Catch me up, Loose ends. With a rough note in the
// box, Draft reply becomes "Write it like me" and Option alone runs it at once; Cmd+Z or Esc brings
// the note back. A draft only fills the box; nothing is sent until the owner presses send.
import { Fragment, useEffect, useRef, useState } from "react";
import type { AssistAction, AssistResult } from "@/engine/assist";
import type { Artifact, MessagePayload, Signal } from "@/engine/types";
import type { CardView, Snapshot } from "@/engine/view";
import type { ApiResult } from "@/lib/api";
import { enterHint, sendsOnEnter, touchOnly, useEnterMode } from "@/lib/enter";
import { AutoText } from "./artifacts";
import { Bubble, defaultChannel, ImprintMark, ownChannels, type OwnChannel } from "./conversation";
import { AppIcon, Avatar, channelName, hueOf, Name } from "./icons";
import { LabelChip, LabelMenu, labelName } from "./labels";
import { labelsOnFor, threadDividers, useMail } from "./mail";
import { EmojiPicker } from "./emoji";
import { dayLabel } from "./time";
import { Icon, Spinner } from "./ui";

type Act = (url: string, body?: unknown, applyDelayMs?: number) => Promise<ApiResult>;

const isMsg = (a: Artifact) => a.kind.startsWith("reply_");
const msgChannel = (a: Artifact): OwnChannel => (a.kind === "reply_whatsapp" ? "whatsapp" : a.kind === "reply_linkedin" ? "linkedin" : a.kind === "reply_slack" ? "slack" : "gmail");

export const ASSISTS: { action: AssistAction; label: string; hint: string; busy: string }[] = [
  { action: "draft", label: "Draft reply", hint: "In your voice, into the box", busy: "Writing a draft…" },
  { action: "catchup", label: "Catch me up", hint: "What you missed here", busy: "Reading the conversation…" },
  { action: "loose_ends", label: "Loose ends", hint: "What each side still owes", busy: "Looking for loose ends…" },
];

const WRITE_IT = { label: "Write it like me", hint: "Your note, as you'd send it" };

function AssistMenu({ index, setIndex, onPick, onClose, hasNote }: { index: number; setIndex: (i: number) => void; onPick: (a: AssistAction) => void; onClose: () => void; hasNote: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && onClose();
    window.addEventListener("mousedown", away);
    return () => window.removeEventListener("mousedown", away);
  }, [onClose]);
  return (
    <div ref={box} role="menu" className="pop absolute bottom-full right-0 z-30 mb-2 w-64 overflow-hidden rounded-xl border border-white/10 bg-raised p-1 shadow-[0_16px_40px_rgba(0,0,0,0.7)]" data-assist-menu>
      {ASSISTS.map((a) => ({ ...a, ...(a.action === "draft" && hasNote ? WRITE_IT : {}) })).map((a, i) => (
        <button key={a.action} role="menuitem" onMouseEnter={() => setIndex(i)} onClick={() => onPick(a.action)} className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left ${index === i ? "bg-white/[0.07]" : ""}`} data-assist={a.action}>
          <span className="min-w-0 flex-1">
            <span className="block text-[14px]">{a.label}</span>
            <span className="block text-[12px] text-muted">{a.hint}</span>
          </span>
          <kbd className="tabular rounded border border-white/10 px-1.5 text-[11px] text-muted">{i + 1}</kbd>
        </button>
      ))}
      <p className="mt-1 border-t border-white/10 px-3 pb-1.5 pt-2 text-[11px] text-muted">{hasNote ? "⌥ with a note in the box writes it out at once." : "Type a rough note first and ⌥ writes it out."} Nothing is sent until you press send.</p>
    </div>
  );
}

function Panel({ result, first, onClose }: { result: AssistResult; first: string; onClose: () => void }) {
  return (
    <div className="rise mb-2 rounded-2xl border border-line bg-raised px-4 py-3 text-[14px]" data-assist-result={result.action}>
      <div className="mb-1.5 flex items-center gap-2 text-[13px] text-muted">
        <ImprintMark size={14} />
        <span className="flex-1 font-medium text-ink">
          {result.action === "catchup" ? (result.scope === "unread" ? `Catch me up · ${result.count} new` : "Catch me up · recent") : "Loose ends"}
        </span>
        <button onClick={onClose} className="rounded p-0.5 text-faint hover:text-ink" aria-label="Close"><Icon name="close" size={13} /></button>
      </div>
      {result.action === "catchup" && (
        <ul className="space-y-1">
          {result.points.map((p, i) => (
            <li key={i} className="flex gap-2 leading-snug"><span className="mt-[9px] h-1 w-1 shrink-0 rounded-full bg-faint" /><span>{p}</span></li>
          ))}
        </ul>
      )}
      {result.action === "loose_ends" && (
        <div className="grid gap-3 sm:grid-cols-2">
          {([["You owe", result.you], [`${first} owes`, result.them]] as const).map(([title, items]) => (
            <div key={title}>
              <p className="text-[12px] text-faint">{title}</p>
              {items.length ? (
                <ul className="mt-0.5 space-y-1">
                  {items.map((x, i) => (
                    <li key={i} className="flex gap-2 leading-snug"><span className="mt-[9px] h-1 w-1 shrink-0 rounded-full bg-faint" /><span>{x}</span></li>
                  ))}
                </ul>
              ) : (
                <p className="mt-0.5 text-muted">Nothing open</p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function Thread({
  card,
  state,
  act,
  onBack,
  focusSignal,
  labelSignal,
  assistSignal,
  onOpen,
  onSide,
  onClose,
}: {
  card: CardView;
  state: Snapshot;
  act: Act;
  onBack?: () => void;
  focusSignal?: number;
  labelSignal?: number;
  assistSignal?: number;
  /** The same person's conversation on another app (or Gmail account): show it instead, or next to this one. */
  onOpen?: (personId: string) => void;
  onSide?: (personId: string) => void;
  /** This is the conversation next to another one: close it. */
  onClose?: () => void;
}) {
  const { loop, person } = card;
  const first = person.displayName.split(" ")[0];
  const active = !!loop && (loop.state === "ready" || loop.state === "needs_clarify");
  const waiting = active ? card.artifacts.find((a) => isMsg(a) && !a.executedAt) : undefined;
  const channels = ownChannels(card);
  const composerId = `reply-${person.id}`;

  const [text, setText] = useState("");
  const [channel, setChannel] = useState<OwnChannel>(defaultChannel(card));
  const [usedDraft, setUsedDraft] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [menuIndex, setMenuIndex] = useState(0);
  const [running, setRunning] = useState<AssistAction | null>(null);
  const [result, setResult] = useState<AssistResult | null>(null);
  const [note, setNote] = useState<{ text: string; undo?: string; drafted?: string } | null>(null);
  // The last draft Imprint put in the box: sent along, so the owner's changes to it teach a rule.
  const [draftedFrom, setDraftedFrom] = useState<string | null>(null);
  // Demo: the same draft with and without the owner's writing rules, to show what they change.
  const [compare, setCompare] = useState<{ with: string; without?: string; showing: "with" | "without"; busy?: boolean } | null>(null);
  const [labelMenu, setLabelMenu] = useState(false);
  const [busy, setBusy] = useState(false);
  // The WhatsApp message this reply quotes.
  const [replyTo, setReplyTo] = useState<Signal | null>(null);
  const [enterMode, setEnterMode] = useEnterMode(channel);
  const quoting = replyTo && channel === "whatsapp" ? replyTo : null;
  const byId = new Map(card.proof.map((x) => [x.externalId, x]));
  const scroller = useRef<HTMLDivElement>(null);
  const altAlone = useRef(false);
  const mail = useMail(card, scroller, labelsOnFor(state, person.account));

  useEffect(() => {
    requestAnimationFrame(() => scroller.current?.scrollTo({ top: scroller.current.scrollHeight }));
  }, []);
  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [card.proof.length]);
  useEffect(() => {
    if (focusSignal) document.getElementById(composerId)?.focus();
  }, [focusSignal, composerId]);
  useEffect(() => {
    if (labelSignal) setLabelMenu(true);
  }, [labelSignal]);
  useEffect(() => {
    if (!assistSignal) return;
    document.getElementById(composerId)?.focus();
    setMenuIndex(0);
    setMenu(true);
  }, [assistSignal, composerId]);

  const run = async (action: AssistAction) => {
    setMenu(false);
    if (running) return;
    setRunning(action);
    setNote(null);
    if (action !== "draft") setResult(null);
    const intent = action === "draft" && text.trim() ? text : undefined;
    const res = (await act(`/api/people/${person.id}/assist`, { action, channel, intent })) as ApiResult & { assist?: AssistResult };
    setRunning(null);
    const r = res.assist;
    if (!r) return setNote(res.error ? { text: res.error } : null);
    if (r.action === "draft") {
      setText(r.text);
      setChannel(r.channel);
      setDraftedFrom(r.text);
      setCompare(state.setup.demo && !intent ? { with: r.text, showing: "with" } : null);
      setNote(intent ? { text: "Written from your note. ⌘Z or Esc brings it back.", undo: intent, drafted: r.text } : { text: "Draft is in your box. Edit it, then send.", drafted: r.text });
      requestAnimationFrame(() => {
        const el = document.getElementById(composerId) as HTMLTextAreaElement | null;
        el?.focus();
        el?.setSelectionRange(el.value.length, el.value.length);
      });
    } else setResult(r);
  };

  const useWaiting = () => {
    if (!waiting) return;
    setText((waiting.payload as MessagePayload).body);
    setDraftedFrom((waiting.payload as MessagePayload).body);
    setChannel(msgChannel(waiting));
    setUsedDraft(waiting.id);
    requestAnimationFrame(() => document.getElementById(composerId)?.focus());
  };

  const send = async () => {
    if (busy || !text.trim()) return;
    setBusy(true);
    let ok: boolean;
    const quote = quoting ? { replyTo: quoting.externalId } : {};
    if (waiting && usedDraft === waiting.id && channel === msgChannel(waiting) && loop) {
      const extras = card.artifacts.filter((a) => !a.executedAt && a.id !== waiting.id).map((a) => a.id);
      const res = await act(`/api/loops/${loop.id}/approve`, { finals: { [waiting.id]: { ...(waiting.payload as MessagePayload), body: text, ...quote } }, skip: extras }, 300);
      ok = !res.error;
    } else {
      const lastSubject = [...card.proof].reverse().find((s) => s.channel === "gmail" && s.subject)?.subject;
      const res = await act(`/api/people/${person.id}/send`, { channel, body: text, draft: draftedFrom ?? undefined, subject: channel === "gmail" && lastSubject ? (lastSubject.startsWith("Re:") ? lastSubject : `Re: ${lastSubject}`) : undefined, ...quote }, 300);
      ok = !res.error;
    }
    if (ok) {
      setText("");
      setReplyTo(null);
      setUsedDraft(null);
      setNote(null);
      setDraftedFrom(null);
      setCompare(null);
    }
    setBusy(false);
  };

  const flip = async (to: "with" | "without") => {
    if (!compare || compare.busy || compare.showing === to) return;
    let body = to === "with" ? compare.with : compare.without;
    if (!body) {
      setCompare({ ...compare, busy: true });
      const res = (await act(`/api/people/${person.id}/assist`, { action: "draft", channel, rules: false })) as ApiResult & { assist?: AssistResult };
      const r = res.assist;
      if (r?.action !== "draft") return setCompare({ ...compare, busy: false });
      body = r.text;
    }
    setCompare((c) => (c ? { ...c, without: to === "without" ? body : c.without, showing: to, busy: false } : c));
    setText(body);
    setDraftedFrom(body);
    setNote((n) => (n ? { ...n, drafted: body } : n));
  };

  const restore = () => {
    if (note?.undo === undefined) return;
    setText(note.undo);
    setNote(null);
    setDraftedFrom(null);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    altAlone.current = e.key === "Alt" && !e.metaKey && !e.ctrlKey && !e.shiftKey;
    const undoKey = (e.key === "Escape" && !menu) || ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "z");
    if (undoKey && note?.undo !== undefined && text === note.drafted) {
      e.preventDefault();
      e.stopPropagation();
      return restore();
    }
    if (menu) {
      const n = ["Digit1", "Digit2", "Digit3"].indexOf(e.code);
      if (n >= 0) {
        e.preventDefault();
        return void run(ASSISTS[n].action);
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        return setMenuIndex((i) => (i + (e.key === "ArrowDown" ? 1 : ASSISTS.length - 1)) % ASSISTS.length);
      }
      if (e.key === "Enter") {
        e.preventDefault();
        return void run(ASSISTS[menuIndex].action);
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        return setMenu(false);
      }
    }
    if (e.key === "Escape" && quoting) {
      e.preventDefault();
      e.stopPropagation();
      return setReplyTo(null);
    }
    if (sendsOnEnter(e, enterMode)) {
      e.preventDefault();
      void send();
    }
  };
  // An emoji where the cursor is in the reply box (the picker stays open for more).
  const [emoji, setEmoji] = useState(false);
  const insertEmoji = (e: string) => {
    const box = document.getElementById(composerId) as HTMLTextAreaElement | null;
    const at = box?.selectionStart ?? text.length;
    const end = box?.selectionEnd ?? at;
    setText(text.slice(0, at) + e + text.slice(end));
    requestAnimationFrame(() => box?.setSelectionRange(at + e.length, at + e.length));
  };
  // The owner's reaction, passed on to WhatsApp/LinkedIn (the same emoji again takes it back).
  const react = async (sig: Signal, key: string) => {
    const res = await act(`/api/people/${person.id}/react`, { signal: sig.externalId, key });
    if (res.error) setNote({ text: res.error });
  };
  const startReply = (sig: Signal) => {
    setReplyTo(sig);
    setChannel("whatsapp");
    requestAnimationFrame(() => document.getElementById(composerId)?.focus());
  };
  const canQuote = channels.includes("whatsapp");
  const hint = enterHint(enterMode);
  const onKeyUp = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Alt" && altAlone.current) {
      e.preventDefault();
      setMenuIndex(0);
      if (text.trim() && !menu) void run("draft");
      else setMenu((m) => !m);
    }
    altAlone.current = false;
  };

  const toggleLabel = (id: string, on: boolean) => void act(`/api/people/${person.id}/label`, { label: id, on });
  const headerChannel = defaultChannel(card);
  // The same person's other conversations that are in the inbox (another app, another Gmail account).
  const also = card.meta.linked.filter((l) => l.app && state.chats.some((c) => c.person.id === l.id));
  let lastDay = "";
  const divider = threadDividers();

  return (
    <section className="flex h-full min-h-0 flex-col" data-thread={person.displayName}>
      <header className="flex items-center gap-3 px-5 pb-3 pt-4">
        {onBack && <button onClick={onBack} className="-ml-1 mr-1 mt-1 text-[22px] leading-none text-muted" aria-label="Back">‹</button>}
        <Avatar name={person.displayName} hue={person.hue} src={person.avatar} alias={person.alias} size={36} />
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold"><Name name={person.displayName} alias={person.alias} /></div>
          <div className="flex min-w-0 items-center gap-1.5 text-[13px] text-muted">
            <AppIcon app={headerChannel} size={13} />
            <span className="shrink-0">{channelName(headerChannel)}{person.company ? ` · ${person.company}` : ""}</span>
            {card.meta.labels.length > 0 && (
              <span className="ml-1 flex min-w-0 gap-1 overflow-hidden" data-thread-labels>
                {card.meta.labels.map((l) => <LabelChip key={l} name={labelName(state, l)} />)}
              </span>
            )}
          </div>
        </div>
        <div className="relative">
          <button onClick={() => setLabelMenu(!labelMenu)} className="rounded-lg p-1.5 text-muted hover:bg-sunk hover:text-ink" title="Label (L)" aria-label="Label" data-label-button>
            <Icon name="tag" size={17} />
          </button>
          {labelMenu && (
            <LabelMenu
              state={state}
              on={card.meta.labels}
              onToggle={toggleLabel}
              onCreate={async (name) => {
                const r = (await act("/api/labels/create", { name })) as ApiResult & { label?: { id: string } };
                if (r.label) toggleLabel(r.label.id, true);
              }}
              onClose={() => setLabelMenu(false)}
              className="absolute right-0 top-full mt-1.5"
            />
          )}
        </div>
        {/* Not watched: no AI on this conversation (sorting by patterns only, no automatic drafts, hidden from Claude Code). */}
        <button
          onClick={() => act(`/api/people/${person.id}/${card.meta.notWatched ? "watch" : "unwatch"}`)}
          className={`rounded-lg px-2 py-1 text-[12px] hover:bg-sunk hover:text-ink ${card.meta.notWatched ? "text-ink" : "text-faint"}`}
          title={card.meta.notWatched ? `Not watched${card.meta.mutedRemote && !card.meta.watch ? " (muted on WhatsApp)" : ""}: no AI works on this conversation. Click to let Imprint watch it.` : "Watched: Imprint sorts it and prepares drafts. Click to turn AI off for this conversation."}
          aria-pressed={card.meta.notWatched}
          data-watch-toggle
        >
          {card.meta.notWatched ? "No AI" : "AI on"}
        </button>
        <button onClick={() => act(`/api/people/${person.id}/${card.meta.unread ? "read" : "unread"}`)} className="rounded-lg p-1.5 text-muted hover:bg-sunk hover:text-ink" title={card.meta.unread ? "Mark read" : "Mark unread (U)"} aria-label="Mark unread">
          <Icon name="unread" size={17} />
        </button>
        <button onClick={() => act(`/api/people/${person.id}/${card.meta.archived ? "unarchive" : "archive"}`)} className="rounded-lg p-1.5 text-muted hover:bg-sunk hover:text-ink" title={card.meta.archived ? "Move to inbox (E)" : "Archive (E)"} aria-label="Archive">
          <Icon name="archive" size={17} />
        </button>
        {onClose && (
          <button onClick={onClose} className="rounded-lg p-1.5 text-muted hover:bg-sunk hover:text-ink" title="Close" aria-label="Close side by side" data-close-side>
            <Icon name="close" size={17} />
          </button>
        )}
      </header>
      {also.length > 0 && (
        <div className="-mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 px-5 pb-2 text-[13px] text-muted" data-also>
          {also.map((l) => (
            <span key={l.id} className="inline-flex items-center gap-1.5" data-also-on={l.app}>
              <AppIcon app={l.app!} size={13} />
              {l.app === person.app && l.account ? `Also in ${l.account}` : `Also on ${channelName(l.app!)}`}
              {onOpen && (
                <button onClick={() => onOpen(l.id)} className="ml-1 font-medium text-ink hover:underline" data-also-open>
                  Open
                </button>
              )}
              {onSide && (
                <button onClick={() => onSide(l.id)} className="font-medium text-ink hover:underline" data-also-side>
                  Side by side
                </button>
              )}
            </span>
          ))}
        </div>
      )}

      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-5 pb-4">
        {mail.earlierButton}
        {mail.rows.map(({ sig, old }, i) => {
          const label = dayLabel(sig.occurredAt, state.now);
          const sep = label !== lastDay;
          lastDay = label;
          // Group chats: who wrote it, WhatsApp-like; the name and photo only on the first of a run.
          const prev = mail.rows[i - 1]?.sig;
          const sender =
            person.group && sig.direction === "inbound"
              ? {
                  name: sig.author ?? "Someone",
                  hue: hueOf(sig.authorId ?? sig.author ?? ""),
                  avatar: sig.authorId ? state.avatars[sig.authorId] : undefined,
                  alias: sig.authorId ? state.aliases[sig.authorId] : undefined,
                  first: sep || !prev || prev.direction !== "inbound" || (prev.authorId ?? prev.author) !== (sig.authorId ?? sig.author),
                }
              : undefined;
          return (
            <Fragment key={sig.id}>
              {sep && <div className="pb-2 pt-5 text-center text-[12px] text-faint">{label}</div>}
              {divider(sig)}
              <div className="group/mail">
                <Bubble
                  s={sig}
                  person={person}
                  earlier={old}
                  footer={mail.labelsUnder(sig, { mobile: !!onBack, quiet: true })}
                  quoted={sig.replyTo ? byId.get(sig.replyTo) : undefined}
                  onReply={canQuote && sig.channel === "whatsapp" && sig.externalId.startsWith("matrix-") ? () => startReply(sig) : undefined}
                  onReact={(sig.channel === "whatsapp" || sig.channel === "linkedin") && sig.externalId.startsWith("matrix-") ? (key) => void react(sig, key) : undefined}
                  sender={sender}
                />
              </div>
            </Fragment>
          );
        })}
      </div>

      <div className="px-5 pb-4 pt-2" style={{ paddingBottom: "max(16px, env(safe-area-inset-bottom))" }}>
        {result && <Panel result={result} first={first} onClose={() => setResult(null)} />}
        {waiting && usedDraft !== waiting.id && !text && (
          <div className="mb-2 flex items-center gap-2 rounded-xl bg-sunk px-3 py-2 text-[13px]" data-waiting-draft>
            <ImprintMark size={14} />
            <span className="min-w-0 flex-1 truncate text-muted">A draft is waiting: “{(waiting.payload as MessagePayload).body}”</span>
            <button onClick={useWaiting} className="rounded-full bg-ink px-3 py-0.5 text-[13px] font-medium text-ground">Use</button>
          </div>
        )}
        {state.setup.testMode && <p data-test-mode className="mb-1.5 px-1 text-[12px] text-warn">Test mode: what you send stays in Imprint and doesn't reach {first}.</p>}
        {running && (
          <p className="mb-1.5 flex items-center gap-2 px-1 text-[12px] text-muted"><Spinner size={11} /> {ASSISTS.find((a) => a.action === running)?.busy}</p>
        )}
        {compare && !running && text === (compare.showing === "with" ? compare.with : compare.without) && (
          <div className="mb-1.5 flex items-center gap-2 px-1 text-[12px] text-muted" data-compare>
            <span>Your writing rules:</span>
            <span className="flex rounded-full bg-sunk p-0.5">
              {(["with", "without"] as const).map((k) => (
                <button key={k} onClick={() => void flip(k)} disabled={compare.busy} className={`rounded-full px-2.5 py-0.5 ${compare.showing === k ? "bg-surface text-ink shadow-sm" : "hover:text-ink"}`} data-compare-option={k}>
                  {k === "with" ? "With" : compare.busy ? "Writing…" : "Without"}
                </button>
              ))}
            </span>
          </div>
        )}
        {note && !running && (note.drafted === undefined || text === note.drafted) && (
          <p className="mb-1.5 px-1 text-[12px] text-muted" data-note>
            {note.text}
            {note.undo !== undefined && (
              <button onClick={restore} className="ml-2 text-ink hover:underline" data-undo-note>Undo</button>
            )}
          </p>
        )}
        {quoting && (
          <div className="mb-1.5 flex items-center gap-2 rounded-xl border-l-[3px] border-accent bg-sunk px-3 py-1.5 text-[13px]" data-replying>
            <span className="min-w-0 flex-1">
              <span className="block font-medium">Replying to {quoting.direction === "outbound" ? "yourself" : (quoting.author ?? person.displayName).split(" ")[0]}</span>
              <span className="block truncate text-muted">{quoting.rawText}</span>
            </span>
            <button onClick={() => setReplyTo(null)} className="rounded p-0.5 text-faint hover:text-ink" title="Cancel the reply (Esc)" aria-label="Cancel the reply"><Icon name="close" size={13} /></button>
          </div>
        )}
        <div className="relative flex items-end gap-2 rounded-[22px] border border-line bg-surface py-1.5 pl-2 pr-1.5">
          {channels.length > 0 && (
            <button
              onClick={() => setChannel(channels[(channels.indexOf(channel) + 1) % channels.length])}
              className="flex h-9 shrink-0 items-center gap-1 rounded-full px-2 text-[12px] text-muted hover:bg-sunk"
              title={`Sending on ${channelName(channel)}${channels.length > 1 ? ". Click to switch." : ""}`}
            >
              <AppIcon app={channel} size={15} />
              {channels.length > 1 && <span className="text-faint">⌄</span>}
            </button>
          )}
          <AutoText id={composerId} value={text} onChange={setText} onKeyDown={onKeyDown} onKeyUp={onKeyUp} placeholder={`Write to ${first}`} className="min-w-0 flex-1 py-1.5 text-[15px] leading-relaxed placeholder:text-faint" maxRows={onBack ? 6 : 10} />
          <div className="relative">
            <button
              onClick={() => setEmoji(!emoji)}
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${emoji ? "bg-sunk text-ink" : "text-muted hover:bg-sunk hover:text-ink"}`}
              title="Emoji"
              aria-label="Emoji"
              aria-expanded={emoji}
              data-emoji-button
            >
              <Icon name="smile" size={18} />
            </button>
            {emoji && <EmojiPicker className="absolute bottom-full right-0 mb-2" onPick={insertEmoji} onClose={() => setEmoji(false)} />}
          </div>
          <div className="relative">
            <button
              onClick={() => { setMenuIndex(0); setMenu(!menu); }}
              disabled={!!running}
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${menu ? "bg-sunk text-ink" : "text-muted hover:bg-sunk hover:text-ink"} disabled:opacity-50`}
              title="Draft reply, catch me up, loose ends (⌥)"
              aria-label="Imprint: draft reply, catch me up, loose ends"
              aria-haspopup="menu"
              aria-expanded={menu}
              data-assist-button
            >
              {running ? <Spinner size={14} /> : <ImprintMark size={18} />}
            </button>
            {menu && <AssistMenu index={menuIndex} setIndex={setMenuIndex} onPick={(a) => void run(a)} onClose={() => setMenu(false)} hasNote={!!text.trim()} />}
          </div>
          <button onClick={send} disabled={busy || !text.trim()} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent text-accent-ink disabled:opacity-30" aria-label="Send" data-send>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
          </button>
        </div>
        {!touchOnly() && (
          <div className="mt-1 flex justify-end px-2 text-[11px] text-faint">
            <button onClick={() => setEnterMode(enterMode === "short" ? "long" : "short")} className="hover:text-ink" title={`${hint.other} (for ${channelName(channel)})`} data-enter-mode={enterMode}>
              {hint.now}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

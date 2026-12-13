import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Artifact, BriefPayload, Channel, CrmPayload, MessagePayload, OfferPayload, Payload, Signal, WhyItem } from "@/engine/types";
import { enterHint, sendsOnEnter, touchOnly, useEnterMode } from "@/lib/enter";
import { INTRO_INSTRUCTION, NUDGE_INSTRUCTION, PASS_INSTRUCTION } from "@/lib/instructions";
import type { CardView } from "@/engine/view";
import { AutoText, BriefView, ChipIcon, chipLabel, CrmEditor, OfferEditor } from "./artifacts";
import { AppIcon, Avatar, channelName, Name } from "./icons";
import { MediaList } from "./media";
import { HoldToTalk } from "./mic";
import { clock, dayLabel, rowTime } from "./time";
import { AccountChip, accountLabel } from "./gmail-accounts";
import { threadDividers, useMail } from "./mail";
import { Icon, SampleTag, Spinner } from "./ui";
import { Linkify } from "./linkify";
import { ReactionPicker, Reactions } from "./emoji";

export type OwnChannel = "gmail" | "whatsapp" | "linkedin" | "slack";

export interface ConvActions {
  approve: (finals: Record<string, Payload>, skip: string[]) => Promise<boolean>;
  post: (action: string, body?: unknown) => Promise<{ payload?: unknown; error?: string } | null>;
  receipt: (id: string, action: "undo" | "ask-again") => Promise<void>;
  person: (action: string, body?: unknown) => Promise<boolean>;
}

const isMsg = (a: Artifact) => a.kind.startsWith("reply_");
const msgChannel = (a: Artifact): OwnChannel => (a.kind === "reply_whatsapp" ? "whatsapp" : a.kind === "reply_linkedin" ? "linkedin" : a.kind === "reply_slack" ? "slack" : "gmail");

export function sendLabel(card: CardView, skip: string[]) {
  const open = card.artifacts.filter((a) => !a.executedAt && !skip.includes(a.id));
  const msg = open.find(isMsg);
  const parts: string[] = [];
  if (msg) parts.push(open.some((a) => a.kind === "offer_doc") ? "Send with offer" : "Send");
  if (open.some((a) => a.kind === "crm_update")) parts.push(parts.length ? "update Attio" : "Log to Attio");
  if (!parts.length && open.some((a) => a.kind === "archive_cold_pitch")) parts.push("Archive");
  if (!parts.length) parts.push("Got it");
  return parts.join(" + ");
}

function steps(card: CardView): string[] {
  const { loop, person, artifacts, proof } = card;
  const first = person.group ? person.displayName : person.displayName.split(" ")[0];
  const out: string[] = [];
  const lastIn = [...proof].reverse().find((s) => s.direction !== "outbound");
  if (loop.triggerType === "followup_due") out.push(`Found a promise you made to ${first} that is now due`);
  else if (loop.triggerType === "granola_promise") out.push(`Found what you promised in the Granola call${lastIn?.subject ? ` “${lastIn.subject}”` : ""}`);
  else if (loop.triggerType === "outbound_silence") out.push(`Noticed ${first} has been quiet for 3 days`);
  else if (loop.triggerType === "manual_pull") out.push(`Saw “${lastIn?.subject ?? "a meeting"}” on your calendar`);
  else if (lastIn) out.push(`Read ${first}'s ${channelName(lastIn.channel)} message`);
  const chans = [...new Set(proof.map((s) => s.channel))].filter((c) => c !== "gcal" && c !== "granola");
  if (chans.length > 1) out.push(`Matched ${first} across ${chans.map(channelName).join(", ")}`);
  for (const a of artifacts) {
    if (a.executedAt) continue;
    if (a.kind === "meeting_brief") out.push("Pulled what's still open from past calls and email");
    if (isMsg(a) && a.why?.some((w) => w.kind === "style")) out.push("Pulled how you write from Imprint");
    if (isMsg(a) && a.why?.some((w) => w.kind === "fact")) out.push(`Checked what Imprint remembers about ${first}`);
    if (isMsg(a)) out.push("Drafted the reply in your style");
    if (a.kind === "crm_update") out.push(`Prepared ${(a.payload as CrmPayload).changes.length} Attio changes`);
    if (a.kind === "offer_doc") out.push("Drafted the offer from your past proposals");
  }
  const cite = artifacts.find((a) => a.learnedCitation && !a.executedAt)?.learnedCitation;
  if (cite) out.push(`Applied what you taught it: ${cite}`);
  return out;
}

export function ownChannels(card: CardView): OwnChannel[] {
  // One conversation, one app: the person's other apps are conversations of their own ("Also on …").
  if (card.person.app) return [card.person.app];
  const id = card.person.identifiers;
  const out: OwnChannel[] = [];
  if (id.emails.length) out.push("gmail");
  // WhatsApp: a phone number, a hidden-number id, or a WhatsApp group (same for LinkedIn groups).
  if (id.phones.length || id.whatsapp?.length || id.groups?.some((g) => g.startsWith("whatsapp-"))) out.push("whatsapp");
  if (id.linkedin.length || id.groups?.some((g) => g.startsWith("linkedin-"))) out.push("linkedin");
  if (id.slack?.length || id.groups?.some((g) => g.startsWith("slack-"))) out.push("slack");
  return out;
}

export function defaultChannel(card: CardView, msg?: Artifact): OwnChannel {
  if (msg) return msgChannel(msg);
  const options = ownChannels(card);
  const last = [...card.proof].reverse().find((s) => (options as Channel[]).includes(s.channel));
  // Without any known address, answer where they wrote last (never fall back to Gmail for a chat).
  return (last?.channel as OwnChannel) ?? options[0] ?? (card.proof.at(-1)?.channel as OwnChannel | undefined) ?? "gmail";
}

const WHY_LABEL: Record<WhyItem["kind"], string> = { chat: "Chat", style: "Style", rule: "Your rule", fact: "Memory", followup: "Promise" };

function Why({ items }: { items: WhyItem[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-1.5">
      <button onClick={() => setOpen(!open)} className="flex items-center gap-1.5 text-[12px] text-muted hover:text-ink" data-why>
        <span className={`inline-block transition-transform ${open ? "rotate-90" : ""}`}>›</span>
        Why this draft · {items.length} {items.length === 1 ? "source" : "sources"}
      </button>
      {open && (
        <ul className="mt-1 space-y-1 pl-4 text-[12px]">
          {items.map((w, i) => (
            <li key={i} className="flex gap-2">
              <span className="w-16 shrink-0 text-faint">{WHY_LABEL[w.kind]}</span>
              <span className="min-w-0">
                <span className={w.kind === "rule" ? "text-good" : ""}>{w.label}</span>
                {w.detail && <span className="text-faint"> · {w.detail}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The message a chat message quotes, small above it. */
function Quote({ q, person, mine }: { q: Signal; person: CardView["person"]; mine: boolean }) {
  const who = q.direction === "outbound" ? "You" : (q.author ?? person.displayName).split(" ")[0];
  return (
    <div className={`mb-1 rounded-lg border-l-[3px] px-2.5 py-1 text-[13px] ${mine ? "border-accent-ink/50 bg-black/10" : "border-accent bg-ground/60"}`} data-quote>
      <div className="font-medium opacity-80">{who}</div>
      <div className="line-clamp-2 opacity-75">{q.rawText}</div>
    </div>
  );
}

export function Bubble({
  s,
  person,
  earlier,
  footer,
  quoted,
  onReply,
  onReact,
  sender,
}: {
  s: Signal;
  person: CardView["person"];
  earlier?: boolean;
  footer?: React.ReactNode;
  quoted?: Signal;
  onReply?: () => void;
  /** WhatsApp, LinkedIn: react with an emoji (the owner's own one again takes it back). */
  onReact?: (emoji: string) => void;
  /** Group chats, someone else's message: who wrote it, WhatsApp-like (photo and name on the first of a run). */
  sender?: { name: string; hue: number; avatar?: string; alias?: string; first: boolean };
}) {
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  if (s.channel === "granola" || s.channel === "gcal") {
    return (
      <div className="mx-auto my-3 w-full max-w-[520px] rounded-2xl bg-sunk px-4 py-3 text-[14px]">
        <div className="flex items-center gap-2 text-[13px] text-muted">
          <AppIcon app={s.channel} size={14} />
          <span className="flex-1 truncate">{s.channel === "granola" ? "Call" : "Meeting"} · {s.subject}</span>
          <span>{clock(s.occurredAt)}</span>
        </div>
        {s.channel === "granola" && (
          <div onClick={() => setOpen(!open)} className={`mt-1.5 cursor-pointer text-left text-ink/80 ${open ? "" : "line-clamp-3"}`}><Linkify text={s.rawText} /></div>
        )}
      </div>
    );
  }
  const mine = s.direction === "outbound";
  const long = s.rawText.length > 320;
  const media = s.media ?? [];
  const onlyMedia = media.length > 0 && !!s.mediaText && !quoted;
  const sticker = onlyMedia && media.length === 1 && !!media[0].sticker;
  const by = !mine ? sender : undefined;
  const bubble = (
    <div className={`group/bubble flex min-w-0 flex-col ${by ? "flex-1" : "my-1"} ${mine ? "items-end" : "items-start"} ${earlier ? "opacity-75" : ""}`} data-signal={s.externalId}>
      <div className={`max-w-[78%] whitespace-pre-line rounded-2xl text-[15px] leading-snug ${sticker ? "w-[140px]" : `${onlyMedia ? "p-1" : "px-3.5 py-2"} ${media.some((a) => a.kind !== "file") ? "w-[320px]" : ""} ${mine ? "bg-accent text-accent-ink" : "bg-sunk text-ink"}`}`}>
        {by?.first && !sticker && (
          <div className={`sender mb-0.5 text-[13px] font-semibold ${onlyMedia ? "px-2 pt-1" : ""}`} style={{ "--hue": by.hue } as React.CSSProperties} data-sender>
            <Name name={by.name} alias={by.alias} />
          </div>
        )}
        {s.subject && s.channel !== "gmail" && <div className={`mb-0.5 text-[13px] font-semibold ${mine ? "text-accent-ink/80" : "text-ink/80"}`}>{s.subject}</div>}
        {quoted && <Quote q={quoted} person={person} mine={mine} />}
        {media.length > 0 && <div className={s.mediaText ? "" : "mb-1.5"}><MediaList media={media} mine={mine} /></div>}
        {!s.mediaText && <span className={long && !open ? "line-clamp-6" : ""}><Linkify text={s.rawText} onDark={!mine} /></span>}
        {long && !s.mediaText && <button onClick={() => setOpen(!open)} className="mt-1 block text-[13px] opacity-70">{open ? "Less" : "More"}</button>}
      </div>
      {s.reactions && s.reactions.length > 0 && <Reactions reactions={s.reactions} onPick={onReact} mine={mine} />}
      <div className="relative mt-0.5 flex items-center gap-1 px-1 text-[11px] text-faint">
        <AppIcon app={s.channel} size={11} />
        {by ? clock(s.occurredAt) : `${mine ? "You" : (s.author ?? person.displayName).split(" ")[0]} · ${clock(s.occurredAt)}`}
        {onReply && (
          <button onClick={onReply} className="ml-1 rounded px-1 opacity-0 hover:text-ink focus:opacity-100 group-hover/bubble:opacity-100 [@media(hover:none)]:opacity-100" title="Reply to this message" data-reply>
            Reply
          </button>
        )}
        {onReact && (
          <button onClick={() => setPicking(!picking)} className={`rounded px-1 hover:text-ink focus:opacity-100 group-hover/bubble:opacity-100 [@media(hover:none)]:opacity-100 ${picking ? "text-ink opacity-100" : "opacity-0"}`} title="React" aria-label="React" data-react-button>
            <Icon name="smile" size={13} />
          </button>
        )}
        {picking && onReact && (
          <ReactionPicker className={`absolute bottom-full mb-1 ${mine ? "right-0" : "left-0"}`} current={s.reactions?.find((r) => r.own)?.key} onPick={onReact} onClose={() => setPicking(false)} />
        )}
      </div>
      {footer}
    </div>
  );
  if (!by) return bubble;
  // The photo by the first message of each run, an empty column of the same width by the next ones.
  return (
    <div className={`flex items-start gap-2 ${by.first ? "mt-2.5" : "mt-0.5"} mb-0.5`}>
      <div className="w-7 shrink-0">{by.first && <Avatar name={by.name} hue={by.hue} src={by.avatar} alias={by.alias} size={28} />}</div>
      {bubble}
    </div>
  );
}

const Check = ({ className = "" }: { className?: string }) => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className={className}><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
);

export function Conversation({
  card,
  now,
  edits,
  setEdit,
  actions,
  onBack,
  focusSignal,
  stepsSignal,
  neverSignal,
  handoffSignal,
  showAccount,
  onOpenPerson,
  sendPending,
  sendBack,
  labelsOn,
  testMode,
}: {
  card: CardView;
  now: number;
  edits: Record<string, Payload>;
  setEdit: (artifactId: string, p: Payload | undefined) => void;
  actions: ConvActions;
  onBack?: () => void;
  focusSignal?: number;
  stepsSignal?: number;
  neverSignal?: number;
  handoffSignal?: number;
  /** Several Gmail accounts connected: name the one this person writes to. */
  showAccount?: boolean;
  /** Open another chat (the same person in another of the owner's accounts). */
  onOpenPerson?: (personId: string) => void;
  /** A Gmail Send to this person is in its undo window: the composer is locked until it goes or is undone. */
  sendPending?: boolean;
  /** A Send written here was undone or failed: its text, to put back in an empty composer. */
  sendBack?: { id: string; body: string };
  /** Learned labels are on for this person's Gmail account: show and correct them on each mail. */
  labelsOn?: boolean;
  /** Sending is turned off for this inbox (DRY_RUN): say so, a sent message only stays here. */
  testMode?: boolean;
}) {
  const { loop, person } = card;
  const first = person.group ? person.displayName : person.displayName.split(" ")[0];
  const loopId = loop?.id ?? person.id;
  const active = !!loop && (loop.state === "ready" || loop.state === "needs_clarify");
  const open = active ? card.artifacts.filter((a) => !a.executedAt) : [];
  const msg = open.find(isMsg);
  const extras = open.filter((a) => !isMsg(a));
  const current = (a: Artifact) => edits[a.id] ?? a.payload;

  const [text, setText] = useState("");
  const [channel, setChannel] = useState<OwnChannel>(defaultChannel(card, msg));
  const [enterMode, setEnterMode] = useEnterMode(channel);
  const hint = enterHint(enterMode);
  const [used, setUsed] = useState(false);
  const [discarded, setDiscarded] = useState(false);
  const [cardOpen, setCardOpen] = useState(true);
  // The card pinned over the top of the chat: the list keeps that much room at its top, so the first
  // message and "Show earlier mail" are never under it.
  const layer = useRef<HTMLDivElement>(null);
  const [cardRoom, setCardRoom] = useState(0);
  useLayoutEffect(() => {
    const root = layer.current;
    if (!root) return;
    const ro = new ResizeObserver(() => measure());
    const measure = () => {
      const el = root.querySelector<HTMLElement>(":scope > .pinned-card");
      setCardRoom(el ? el.offsetHeight + 20 : 0);
    };
    const watch = () => {
      ro.disconnect();
      const el = root.querySelector<HTMLElement>(":scope > .pinned-card");
      if (el) ro.observe(el);
      measure();
    };
    const mo = new MutationObserver(watch);
    mo.observe(root, { childList: true });
    watch();
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, []);
  const [stepsOpen, setStepsOpen] = useState(false);
  const [skip, setSkip] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"person" | "imprint">("person");
  const [more, setMore] = useState(false);
  const [handMenu, setHandMenu] = useState(false);
  const working = loop?.state === "prepping";
  const scroller = useRef<HTMLDivElement>(null);
  const mail = useMail(card, scroller, !!labelsOn);
  const composerId = `compose-${loopId}`;

  useEffect(() => {
    setText("");
    setChannel(defaultChannel(card, msg));
    setUsed(false);
    setDiscarded(false);
    setCardOpen(true);
    setStepsOpen(false);
    setSkip([]);
    setExpanded(null);
    setMenu(false);
    setNote(null);
    setMode("person");
    setMore(false);
    setHandMenu(false);
    requestAnimationFrame(() => scroller.current?.scrollTo({ top: scroller.current.scrollHeight }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loopId]);
  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [card.proof.length]);
  useEffect(() => {
    if (stepsSignal) {
      setCardOpen(true);
      setStepsOpen((o) => !o);
    }
  }, [stepsSignal]);
  useEffect(() => {
    if (neverSignal) setMenu(true);
  }, [neverSignal]);
  const startHandoff = () => {
    setMode("imprint");
    setHandMenu(false);
    requestAnimationFrame(() => document.getElementById(composerId)?.focus());
  };
  useEffect(() => {
    if (handoffSignal) startHandoff();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handoffSignal]);

  const hasWork = !!loop && (card.artifacts.length > 0 || loop.state === "needs_clarify" || !!loop.graduationOffer || !!loop.offerUnlockPrompt);
  const showCard = ((active && hasWork) || working) && !discarded;
  const drafting = !!loop?.drafting;
  const offerDraft = !!loop && loop.state === "ready" && !hasWork && !drafting && !discarded;
  const draftChannel = msg ? msgChannel(msg) : null;
  const withDraft = !!msg && used && !discarded && channel === draftChannel;
  const riding = withDraft ? extras.filter((a) => !skip.includes(a.id) && a.kind !== "meeting_brief") : [];

  const toGmail = card.meta.inGmail && channel === "gmail";
  const use = () => {
    if (!msg) return;
    if (msg.kind === "reply_email" && card.meta.inGmail) {
      setNote("Saving to your Drafts…");
      void actions.post("gmail-draft", { artifactId: msg.id, body: (current(msg) as MessagePayload).body }).then((res) => setNote(res?.error ? null : "Also in your Drafts. Press Send here, or send it from your mail app."));
    }
    setText((current(msg) as MessagePayload).body);
    setChannel(msgChannel(msg));
    setUsed(true);
    setCardOpen(false);
    requestAnimationFrame(() => {
      const el = document.getElementById(composerId) as HTMLTextAreaElement | null;
      el?.focus();
      el?.setSelectionRange(0, 0);
      if (el) el.scrollTop = 0;
    });
  };
  useEffect(() => {
    if (!focusSignal) return;
    if (msg && !used) use();
    else document.getElementById(composerId)?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusSignal]);

  const switchChannel = async (next: OwnChannel) => {
    setChannel(next);
    if (!used || !msg || discarded || next === msgChannel(msg)) return;
    setNote(`Rewriting the draft for ${channelName(next)}…`);
    const res = await actions.post("channel", { artifactId: msg.id, channel: next });
    if (res?.payload) {
      setText((res.payload as MessagePayload).body);
      setNote(`Rewrote the draft for ${channelName(next)}`);
    } else setNote(res?.error ?? null);
  };

  const finalsFor = (list: Artifact[]) => {
    const f: Record<string, Payload> = {};
    for (const a of list) if (edits[a.id]) f[a.id] = edits[a.id];
    return f;
  };

  useEffect(() => {
    if (sendBack && !text.trim()) setText(sendBack.body);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sendBack?.id]);

  const send = async () => {
    if (busy || sendPending || !text.trim()) return;
    setBusy(true);
    let ok: boolean;
    if (mode === "imprint") {
      ok = await actions.person("handoff", { instruction: text.trim() });
      if (ok) {
        setMode("person");
        setDiscarded(false);
        setCardOpen(true);
      }
    } else if (msg && !discarded && channel === draftChannel && loop.state !== "needs_clarify") {
      const finals = finalsFor(extras);
      finals[msg.id] = { ...(current(msg) as MessagePayload), body: text };
      ok = await actions.approve(finals, used ? skip : [...skip, ...extras.map((a) => a.id)]);
    } else {
      const lastSubject = [...card.proof].reverse().find((s) => s.channel === "gmail" && s.subject)?.subject;
      ok = await actions.person("send", { channel, body: text, subject: channel === "gmail" && lastSubject ? (lastSubject.startsWith("Re:") ? lastSubject : `Re: ${lastSubject}`) : undefined });
    }
    if (ok) {
      setText("");
      setUsed(false);
      setNote(null);
    }
    setBusy(false);
  };

  const runExtras = async () => {
    if (busy) return;
    setBusy(true);
    await actions.approve(finalsFor(extras), skip);
    setBusy(false);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        if (text.trim()) void send();
        else if (msg && !used) use();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const voice = async (instruction: string) => {
    setNote(`“${instruction}”`);
    let applied = false;
    if (text.trim() && msg) {
      const res = await actions.post("rewrite", { artifactId: msg.id, payload: { ...(current(msg) as MessagePayload), body: text }, instruction });
      if (res?.payload) {
        setText((res.payload as MessagePayload).body);
        applied = true;
      }
    }
    const offer = open.find((a) => a.kind === "offer_doc");
    if (offer) {
      const res = await actions.post("rewrite", { artifactId: offer.id, payload: current(offer), instruction });
      if (res?.payload) {
        setEdit(offer.id, res.payload as Payload);
        applied = true;
      }
    }
    setNote(applied ? `Changed: “${instruction}”` : "Couldn't apply that. Edit the text directly.");
  };

  const s = active ? steps(card) : [];
  const cite = open.find((a) => a.learnedCitation)?.learnedCitation;
  const sentVia = [...card.proof].reverse().find((x) => x.direction === "outbound" && x.externalId.startsWith("sent-"));
  const channels = ownChannels(card);
  const headerChannel = defaultChannel(card);
  let lastDay = "";
  const divider = threadDividers();
  const inline = !!onBack;
  const pin = inline ? "relative mx-auto my-3" : "absolute inset-x-3 top-3 z-10 mx-auto md:inset-x-5 pinned-card";
  const cardLayer = (
    <>
        {drafting && !showCard && (
          <div className={`${pin} max-w-[600px] rounded-2xl border border-line bg-raised px-4 py-3 shadow-[0_12px_32px_rgba(0,0,0,0.55)]`}>
            <div className="flex items-center gap-2 text-[14px]">
              <span className="text-muted"><Spinner size={13} /></span>
              <ImprintMark size={16} />
              <span className="font-semibold">Imprint</span>
              <span className="text-muted">is drafting a reply</span>
            </div>
          </div>
        )}

        {offerDraft && (
          <div className={`${pin} flex max-w-[600px] flex-wrap items-center gap-2 rounded-2xl border border-line bg-raised px-4 py-2.5 text-[14px] shadow-[0_12px_32px_rgba(0,0,0,0.55)]`}>
            <ImprintMark size={16} />
            <span className="min-w-0 flex-1 truncate text-muted">Not drafted · {card.meta.reason}</span>
            <button onClick={() => actions.person("draft")} className="rounded-full bg-ink px-3.5 py-1 text-[13px] font-medium text-ground">Draft reply</button>
          </div>
        )}

        {showCard && working && (
          <div className={`${pin} max-w-[600px] rounded-2xl border border-line bg-raised px-4 py-3 shadow-[0_12px_32px_rgba(0,0,0,0.55)]`}>
            <div className="flex items-center gap-2 text-[14px]">
              <span className="text-muted"><Spinner size={13} /></span>
              <ImprintMark size={16} />
              <span className="font-semibold">Imprint</span>
              <span className="text-muted">working</span>
              <span className="flex-1" />
              <button onClick={() => actions.person("takeback")} className="text-[13px] text-muted hover:text-ink">Take it back</button>
            </div>
            {loop.handoff && <p className="mt-1.5 text-[13px] text-muted">You asked: “{loop.handoff.instruction}”</p>}
          </div>
        )}

        {showCard && !working && !cardOpen && (
          <button onClick={() => setCardOpen(true)} className={`${inline ? "relative mx-auto my-3 w-fit" : "absolute left-1/2 top-3 z-10 -translate-x-1/2"} flex items-center gap-2 rounded-full border border-line bg-raised px-3.5 py-1.5 text-[13px] shadow-[0_6px_18px_rgba(0,0,0,0.5)]`}>
            <Check className="text-good" />
            <ImprintMark />
            <span className="font-medium">Imprint</span>
            <span className="text-muted">{used ? "Draft is in your message box" : loop.state === "needs_clarify" ? "Needs one answer" : "Done · show"}</span>
            <span className="text-faint">⌄</span>
          </button>
        )}

        {showCard && !working && cardOpen && (
          <div className={`${pin} ${inline ? "" : "max-h-[calc(100%-24px)] overflow-y-auto"} max-w-[600px] rounded-2xl border border-line bg-raised px-4 py-3 shadow-[0_12px_32px_rgba(0,0,0,0.55)]`}>
            <div className="flex items-center gap-2 text-[14px]">
              <Check className={loop.state === "needs_clarify" ? "text-warn" : "text-good"} />
              <ImprintMark size={16} />
              <span className="font-semibold">Imprint</span>
              <span className="text-muted">{loop.state === "needs_clarify" ? "needs you" : "done"}</span>
              <span className="text-[12px] text-faint">{rowTime(loop.updatedAt, now)}</span>
              <span className="flex-1" />
              <button onClick={() => setCardOpen(false)} className="px-1 text-faint hover:text-ink" aria-label="Collapse">⌃</button>
            </div>
            {loop.handoff && <p className="mt-1.5 text-[13px] text-muted">You asked: “{loop.handoff.instruction}”</p>}

            {s.length > 0 && (
              <div className="mt-2">
                <button onClick={() => setStepsOpen(!stepsOpen)} className="flex items-center gap-1.5 text-[13px] text-muted hover:text-ink">
                  <span className={`inline-block transition-transform ${stepsOpen ? "rotate-90" : ""}`}>›</span>
                  What Imprint did · {s.length} steps
                </button>
                {stepsOpen && (
                  <ol className="mt-1.5 space-y-1 pl-4 text-[13px]">
                    {s.map((x, i) => (
                      <li key={i} className="flex gap-2"><span className="tabular w-4 shrink-0 text-faint">{i + 1}.</span><span>{x}</span></li>
                    ))}
                  </ol>
                )}
              </div>
            )}

            <div className="mt-1.5 flex items-center gap-1.5 text-[13px]">
              {loop.state === "needs_clarify" ? (
                <span className="text-warn">One answer and it finishes the draft</span>
              ) : (
                <><Check className="text-good" /><span>Finished and drafted for your OK</span></>
              )}
            </div>

            {extras.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {extras.map((a) => {
                  const off = skip.includes(a.id);
                  const toggle = a.kind === "crm_update" || a.kind === "offer_doc";
                  return (
                    <span key={a.id} className={`flex items-center gap-1.5 rounded-lg border border-line py-1 pl-2.5 pr-1.5 text-[13px] ${expanded === a.id ? "bg-sunk" : "bg-ground/60"} ${off ? "opacity-45" : ""}`}>
                      <button onClick={() => setExpanded(expanded === a.id ? null : a.id)} className="flex items-center gap-1.5">
                        <ChipIcon a={a} />
                        <span className={off ? "line-through" : ""}>{chipLabel(a, current(a))}</span>
                        {edits[a.id] && <span className="text-faint">· edited</span>}
                      </button>
                      {toggle && (
                        <button
                          onClick={() => setSkip((x) => (x.includes(a.id) ? x.filter((y) => y !== a.id) : [...x, a.id]))}
                          className="flex h-5 w-5 items-center justify-center rounded text-faint hover:bg-sunk hover:text-ink"
                          title={off ? "Include" : "Leave out"}
                        >
                          {off ? "+" : "×"}
                        </button>
                      )}
                    </span>
                  );
                })}
              </div>
            )}
            {extras.map((a) =>
              expanded === a.id ? (
                <div key={a.id} className="mt-2 max-h-[34vh] overflow-y-auto rounded-xl bg-sunk/70 px-4 py-3">
                  {a.kind === "crm_update" && <CrmEditor value={current(a) as CrmPayload} onChange={(p) => setEdit(a.id, p)} />}
                  {a.kind === "offer_doc" && <OfferEditor value={current(a) as OfferPayload} onChange={(p) => setEdit(a.id, p)} />}
                  {a.kind === "meeting_brief" && <BriefView value={current(a) as BriefPayload} />}
                  {a.kind === "archive_cold_pitch" && <p className="text-[14px] text-muted">Looks like a cold pitch. Archive without replying.</p>}
                </div>
              ) : null,
            )}

            {loop.offerUnlockPrompt && <OfferUnlock post={actions.post} />}

            {loop.graduationOffer && (
              <div className="mt-2 flex flex-wrap items-center gap-2 rounded-xl bg-sunk px-3 py-2 text-[13px]">
                <AppIcon app={loop.graduationOffer.patternKey === "chat_reply" ? (msg ? msgChannel(msg) : "whatsapp") : "attio"} size={14} />
                <span className="flex-1">{loop.graduationOffer.text}</span>
                <button onClick={() => actions.post("graduate", { accept: false })} className="text-muted hover:text-ink">Not yet</button>
                <button onClick={() => actions.post("graduate", { accept: true })} className="rounded-full bg-ink px-3 py-1 text-ground">{loop.graduationOffer.patternKey === "chat_reply" ? "Let it run" : "Yes, handle silently"}</button>
              </div>
            )}

            {loop.state === "needs_clarify" && loop.clarify && (
              <div className="mt-3">
                <p className="text-[15px] font-medium">{loop.clarify.question}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {loop.clarify.pills.map((p) => (
                    <button key={p} onClick={() => actions.post("clarify", { answer: p })} className="rounded-full bg-sunk px-3.5 py-1.5 text-[14px] hover:bg-ink hover:text-ground">{p}</button>
                  ))}
                </div>
              </div>
            )}

            {msg && loop.state !== "needs_clarify" && (
              <>
                <div className="mb-1 mt-3 flex items-center gap-1.5 text-[12px] font-medium text-muted">
                  Response
                  <span className="font-normal text-faint">· {channelName(msgChannel(msg))}{(current(msg) as MessagePayload).subject ? ` · ${(current(msg) as MessagePayload).subject}` : ""}</span>
                </div>
                <button onClick={use} className="block w-full whitespace-pre-line rounded-xl border border-line px-3.5 py-2.5 text-left text-[14px] leading-relaxed hover:border-ink/30">
                  <span className="line-clamp-6">{(current(msg) as MessagePayload).body}</span>
                </button>
                {cite && <p className="mt-1.5 text-[12px] text-good">Learned · {cite}</p>}
                {!!msg.why?.length && <Why key={msg.id} items={msg.why} />}
              </>
            )}

            {loop.state !== "needs_clarify" && (
              <div className="mt-3 flex items-center gap-2">
                {msg ? (
                  <button onClick={use} className="flex items-center gap-1.5 rounded-full bg-ink px-4 py-1.5 text-[14px] font-medium text-ground">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M4 20h4L19 9l-4-4L4 16z" /></svg>
                    Use
                  </button>
                ) : (
                  <button onClick={runExtras} disabled={busy} className="rounded-full bg-ink px-4 py-1.5 text-[14px] font-medium text-ground disabled:opacity-50">{sendLabel(card, skip)}</button>
                )}
                <span className="flex-1" />
                {loop.handoff && <button onClick={() => actions.person("takeback")} className="px-2 text-[13px] text-muted hover:text-ink">Take it back</button>}
                <button onClick={() => setDiscarded(true)} className="flex items-center gap-1 px-2 text-[13px] text-muted hover:text-ink">× Discard</button>
              </div>
            )}
          </div>
        )}
    </>
  );

  return (
    <section className="flex h-full min-h-0 flex-col">
      <header className="flex items-center gap-3 border-b border-line/60 px-5 py-3">
        {onBack && <button onClick={onBack} className="-ml-1 mr-1 text-[22px] leading-none text-muted" aria-label="Back">‹</button>}
        <Avatar name={person.displayName} hue={person.hue} src={person.avatar} alias={person.alias} size={36} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate font-semibold"><Name name={person.displayName} alias={person.alias} /></span>
            {person.sample && <SampleTag />}
            {showAccount && person.account && <AccountChip email={person.account} />}
            {loop?.decayLabel && active && <span className="hidden shrink-0 text-[12px] text-warn md:inline">{loop.decayLabel}</span>}
          </div>
          <div className="flex items-center gap-1.5 text-[13px] text-muted">
            <AppIcon app={headerChannel} size={13} />
            <span className="truncate">{channelName(headerChannel)}{person.company ? ` · ${person.company}` : ""}</span>
          </div>
          {card.meta.linked.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-2 text-[12px] text-muted" data-linked>
              {card.meta.linked.map((l) => (
                <button key={l.id} onClick={() => onOpenPerson?.(l.id)} className="py-0.5 underline decoration-line underline-offset-2 hover:text-ink" title={l.account ? `${l.displayName} at ${l.account}` : l.displayName}>
                  Also writes to {l.account ? accountLabel(l.account) : "another account"}
                </button>
              ))}
            </div>
          )}
        </div>
        {(active || card.meta.reasonBy === "you") && <button
          onClick={() => actions.person(card.meta.important ? "other" : "important")}
          className="hidden shrink-0 items-center gap-1.5 rounded-full bg-sunk px-3 py-1 text-[12px] text-muted hover:text-ink md:flex"
          title={`${card.meta.reason}. Click to move to ${card.meta.important ? "Other" : "Important"}.`}
          data-importance={card.meta.important ? "important" : "other"}
        >
          <span className={`h-1.5 w-1.5 rounded-full ${card.meta.important ? "bg-accent" : "bg-faint"}`} />
          {card.meta.important ? "Important" : "Other"}
        </button>}
        <button onClick={() => actions.person("scope")} className="hidden shrink-0 items-center gap-1.5 rounded-full bg-sunk px-3 py-1 text-[12px] text-muted hover:text-ink md:flex" title={person.scope === "work" ? "Work contact. Click to make personal." : "Personal contact, kept out of work. Click to make work."}>
          <span className={`h-1.5 w-1.5 rounded-full ${person.scope === "work" ? "bg-good" : "bg-faint"}`} />
          {person.scope === "work" ? "Work" : "Personal"}
        </button>
        <div className="relative">
          <button onClick={() => setHandMenu(!handMenu)} className="flex items-center gap-1.5 rounded-full border border-line px-3 py-1 text-[13px] hover:bg-sunk">
            <ImprintMark size={13} /> <span className="hidden md:inline">Hand off</span> <Icon name="arrow" size={13} />
          </button>
          {handMenu && (
            <div className="absolute right-0 top-full z-30 mt-1.5 w-64 overflow-hidden rounded-xl border border-line bg-raised p-1 shadow-xl">
              <button onClick={startHandoff} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[14px] hover:bg-sunk">
                <Icon name="pencil" size={14} className="text-muted" /> Tell Imprint what to do
              </button>
              {[
                ...(person.judgment?.kind === "pitch" || person.judgment?.kind === "warm_pitch" ? [["Pass politely", PASS_INSTRUCTION]] : []),
                ...(person.judgment?.kind === "intro_request" ? [["Make the intro", INTRO_INSTRUCTION]] : []),
                ["Draft a reply", "Reply to the last message"],
                ["Nudge them", NUDGE_INSTRUCTION],
                ["Propose a time", "Offer two times for a 20-minute call this week"],
              ].map(([label, instruction]) => (
                <button key={label} onClick={() => { setHandMenu(false); void actions.person("handoff", { instruction }); setDiscarded(false); setCardOpen(true); }} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[14px] hover:bg-sunk">
                  <span className="w-[14px]" /> {label}
                </button>
              ))}
              <p className="px-3 pb-1.5 pt-1 text-[11px] text-faint">Imprint drafts it. Nothing goes out until you send.</p>
            </div>
          )}
        </div>
        <button onClick={() => actions.person(card.meta.archived ? "unarchive" : "archive")} className="rounded-lg p-1.5 text-muted hover:bg-sunk hover:text-ink" title={card.meta.archived ? "Move to inbox (E)" : "Archive (E)"}>
          <Icon name="archive" size={17} />
        </button>
        <div className="relative">
          <button onClick={() => setMore(!more)} className="rounded-lg p-1.5 text-muted hover:bg-sunk hover:text-ink" aria-label="More">
            <Icon name="more" size={17} />
          </button>
          {more && (
            <div className="absolute right-0 top-full z-30 mt-1.5 w-56 overflow-hidden rounded-xl border border-line bg-raised p-1 shadow-xl text-[14px]">
              <button onClick={() => { setMore(false); void actions.person(card.meta.snoozed ? "unsnooze" : "snooze"); }} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left hover:bg-sunk"><Icon name="clock" size={14} className="text-muted" />{card.meta.snoozed ? "Unsnooze" : "Snooze until tomorrow"}</button>
              <button onClick={() => { setMore(false); void actions.person("unread"); }} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left hover:bg-sunk"><span className="mx-[3px] h-2 w-2 rounded-full bg-unread" />Mark unread</button>
              <button onClick={() => { setMore(false); void actions.person(card.meta.notWatched ? "watch" : "unwatch"); }} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left hover:bg-sunk" data-watch-toggle><Icon name="layers" size={14} className="text-muted" />{card.meta.notWatched ? "Let Imprint watch it (AI on)" : "Don't watch (no AI)"}</button>
              <button onClick={() => { setMore(false); void actions.person(card.meta.important ? "other" : "important"); }} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left hover:bg-sunk md:hidden"><Icon name="layers" size={14} className="text-muted" />{card.meta.important ? "Move to Other" : "Mark important"}</button>
              <button onClick={() => { setMore(false); void actions.person("scope"); }} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left hover:bg-sunk md:hidden"><Icon name="briefcase" size={14} className="text-muted" />{person.scope === "work" ? "Make personal" : "Make work"}</button>
              {active && <button onClick={() => { setMore(false); setMenu(true); }} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-warn hover:bg-sunk"><Icon name="close" size={14} />Never show me {first}</button>}
            </div>
          )}
        </div>
      </header>

      {menu && active && (
        <div className="mx-5 mt-2 flex flex-wrap items-center gap-2 rounded-xl bg-sunk px-4 py-2.5 text-[14px]">
          <span className="flex-1">Never show me anything from {person.displayName} again?</span>
          <button onClick={() => setMenu(false)} className="text-muted hover:text-ink">Cancel</button>
          {person.identifiers.emails[0] && (
            <button onClick={() => actions.post("never", { matchType: "domain" })} className="rounded-full bg-surface px-3 py-1">Block {person.identifiers.emails[0].split("@")[1]}</button>
          )}
          <button onClick={() => actions.post("never", { matchType: "sender" })} className="rounded-full bg-ink px-3 py-1 text-ground">Block {first}</button>
        </div>
      )}

      <div ref={layer} className="relative min-h-0 flex-1">
        <div ref={scroller} className="h-full overflow-y-auto px-5 pb-4" style={!inline && cardRoom ? { paddingTop: cardRoom } : undefined}>
          {mail.earlierButton}
          {mail.rows.map(({ sig, old }) => {
            const label = dayLabel(sig.occurredAt, now);
            const sep = label !== lastDay;
            lastDay = label;
            return (
              <Fragment key={sig.id}>
                {sep && <div className="pb-2 pt-5 text-center text-[12px] text-faint">{label}</div>}
                {divider(sig)}
                <Bubble s={sig} person={person} earlier={old} footer={mail.labelsUnder(sig, { mobile: !!onBack })} quoted={sig.replyTo ? card.proof.find((x) => x.externalId === sig.replyTo) : undefined} />
              </Fragment>
            );
          })}
          {card.receipts.map((r) => (
            <div key={r.id} className={`mx-auto my-3 flex max-w-[520px] items-center gap-2 text-[13px] text-muted ${r.undone ? "line-through opacity-60" : ""}`}>
              <AppIcon app={r.patternKey === "archive_cold_pitch" ? "gmail" : "attio"} size={13} />
              <span className="flex-1">Handled silently: {r.text}</span>
              {!r.undone && <button onClick={() => actions.receipt(r.id, "undo")} className="text-ink hover:underline">Undo</button>}
            </div>
          ))}
          {inline && cardLayer}
        </div>

        {!inline && cardLayer}
      </div>

      <div className="px-5 pb-4 pt-2" style={{ paddingBottom: "max(16px, env(safe-area-inset-bottom))" }}>
        {loop?.state === "waiting_on" && !text && (
          <p className="mb-2 flex items-center gap-2 px-1 text-[13px] text-muted">
            {sentVia && <><Check className="text-good" /> Sent on {channelName(sentVia.channel)}.</>} {loop.waitingLabel}.
          </p>
        )}
        {loop?.state === "handled_silent" && !text && <p className="mb-2 flex items-center gap-2 px-1 text-[13px] text-muted"><Check className="text-good" /> Handled silently.</p>}
        {discarded && msg && (
          <p className="mb-2 px-1 text-[13px] text-muted">Draft discarded. <button onClick={() => { setDiscarded(false); setCardOpen(true); }} className="text-ink hover:underline">Show it again</button></p>
        )}
        {riding.length > 0 && (
          <p className="mb-1.5 flex flex-wrap items-center gap-1.5 px-1 text-[12px] text-muted">
            Goes out with
            {riding.map((a) => (
              <span key={a.id} className="flex items-center gap-1 rounded-md bg-sunk px-1.5 py-0.5"><ChipIcon a={a} />{chipLabel(a, current(a))}</span>
            ))}
          </p>
        )}
        {used && msg && channel !== draftChannel && !note?.startsWith("Rewriting") && <p className="mb-1.5 px-1 text-[12px] text-warn">On {channelName(channel)} this goes out as your own message. The Attio and offer items stay with the draft.</p>}
        {note && <p className="mb-1.5 px-1 text-[12px] text-muted">{note}</p>}
        {testMode && mode !== "imprint" && <p data-test-mode className="mb-1.5 px-1 text-[12px] text-warn">Test mode: what you send stays in Imprint and doesn't reach {first}.</p>}

        <div className="flex items-end gap-2 rounded-[22px] border border-line bg-surface py-1.5 pl-2 pr-1.5 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
          {mode === "imprint" ? (
            <button onClick={() => setMode("person")} className="flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-sunk px-2.5 text-[13px] font-medium" title="Back to writing to the person">
              <ImprintMark size={13} /> Imprint <Icon name="close" size={12} className="text-faint" />
            </button>
          ) : channels.length > 0 && (
            <button
              onClick={() => void switchChannel(channels[(channels.indexOf(channel) + 1) % channels.length])}
              className="flex h-9 shrink-0 items-center gap-1 rounded-full px-2 text-[12px] text-muted hover:bg-sunk"
              title={`Sending on ${channelName(channel)}. Click to switch.`}
            >
              <AppIcon app={channel} size={15} />
              {channels.length > 1 && <span className="text-faint">⌄</span>}
            </button>
          )}
          <AutoText
            id={composerId}
            value={text}
            onChange={setText}
            // Cmd/Ctrl+Enter is the page-wide shortcut above; here only Enter alone (short messages).
            onKeyDown={(e) => {
              if (e.metaKey || e.ctrlKey || mode === "imprint" || !sendsOnEnter(e, enterMode)) return;
              e.preventDefault();
              void send();
            }}
            disabled={sendPending}
            placeholder={sendPending ? "Sending… Undo below to change it" : mode === "imprint" ? `Tell Imprint what to do, like “send the deck and offer Thursday”` : `Write to ${first}`}
            className="min-w-0 flex-1 py-1.5 text-[15px] leading-relaxed placeholder:text-faint"
            maxRows={onBack ? 6 : 10}
          />
          <HoldToTalk onInstruction={voice} compact />
          <button
            onClick={send}
            disabled={busy || sendPending || !text.trim()}
            className={`flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full bg-accent text-[14px] font-medium text-accent-ink disabled:opacity-30 ${mode === "imprint" || toGmail || (withDraft && riding.length) ? "px-3.5" : "w-9"}`}
            aria-label="Send"
          >
            {mode === "imprint" ? <span>Hand off</span> : toGmail ? <span>{busy ? "Sending…" : "Send"}</span> : withDraft && riding.length ? <span>{busy ? "Sending…" : sendLabel(card, [...skip, ...extras.filter((a) => a.kind === "meeting_brief").map((a) => a.id)])}</span> : null}
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
          </button>
        </div>
        {!touchOnly() && mode !== "imprint" && (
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

export function ImprintMark({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M5.2 14.6c.6-1.2.9-2.7.9-4.5a3.9 3.9 0 0 1 7.8 0c0 2-.3 3.9-.9 5.6" />
      <path d="M8.3 16.6c.6-1.6.9-3.8.9-6.4a.8.8 0 0 1 1.6 0c0 .9 0 1.8-.1 2.6" />
      <path d="M3.6 11.9c-.1-.6-.1-1.2-.1-1.8a6.5 6.5 0 0 1 11.3-4.4" />
      <path d="M16.3 8.3c.1.6.2 1.2.2 1.8 0 1.3-.1 2.6-.4 3.8" />
    </svg>
  );
}

function OfferUnlock({ post }: { post: ConvActions["post"] }) {
  const [busy, setBusy] = useState(false);
  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    const docs = await Promise.all(Array.from(files).map(async (f) => ({ title: f.name, text: /\.(md|txt)$/i.test(f.name) ? await f.text() : f.name })));
    await post("offer-upload", { docs });
    setBusy(false);
  };
  return (
    <div className="mt-2 rounded-xl border border-dashed border-line px-3 py-2.5 text-[13px]">
      <div>Want me to draft the offer too? Drop 3 past proposals or connect a Drive folder.</div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <label className="cursor-pointer rounded-full bg-sunk px-3 py-1">
          Choose files
          <input type="file" multiple className="hidden" accept=".pdf,.docx,.md,.txt" onChange={(e) => upload(e.target.files)} />
        </label>
        <button
          onClick={() => {
            setBusy(true);
            void post("offer-upload", {}).then(() => setBusy(false));
          }}
          className="flex items-center gap-1.5 rounded-full bg-sunk px-3 py-1"
        >
          <AppIcon app="gdrive" size={13} /> Use my Proposals folder
        </button>
        {busy && <span className="text-muted">Reading…</span>}
      </div>
    </div>
  );
}

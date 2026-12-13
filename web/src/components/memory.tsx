import { useState } from "react";
import { relationshipFrom } from "@/lib/shared";
import type { Lens, Scope } from "@/engine/types";
import type { Snapshot } from "@/engine/view";
import type { ApiResult } from "@/lib/api";
import { AppIcon, Avatar, channelName, Name } from "./icons";
import type { Me } from "@/lib/api";
import { Account } from "./account";
import { Models } from "./models";
import { CompanyCard } from "./company";
import { bridgeView, ChatConnect } from "./connect";
import { GmailAccounts } from "./gmail-accounts";
import { OAuthConnect } from "./onboarding";
import { Icon } from "./ui";

type Act = (url: string, body?: unknown) => Promise<ApiResult>;

const VIA: Record<string, string> = {
  google: "Google sign-in",
  granola_api: "Granola key",
  beeper_server: "through Beeper",
  matrix: "through your own AInbox server",
  attio_oauth: "Attio sign-in",
};

const TABS = ["How you write", "How you decide", "People", "Ongoing", "Files", "Never", "Connected", "Models", "Account"] as const;
type Tab = (typeof TABS)[number];

function Saved({ from }: { from?: string }) {
  return (
    <span className="flex shrink-0 items-center gap-1 text-[12px] text-good">
      <Icon name="check" size={12} /> Saved{from ? <span className="text-faint"> · {from}</span> : null}
    </span>
  );
}

function LensCard({ lens, act }: { lens: Lens; act: Act }) {
  const [title, setTitle] = useState(lens.title);
  const [instruction, setInstruction] = useState(lens.instruction);
  const dirty = title !== lens.title || instruction !== lens.instruction;
  return (
    <div className={`px-4 py-3 ${lens.active ? "" : "opacity-50"}`}>
      <div className="flex items-center gap-2 text-[12px] text-faint">
        <span className="capitalize">{lens.domain.replace("_", " ")}</span>
        <span className="flex-1" />
        <Saved from={lens.sourceLabel} />
      </div>
      <input value={title} onChange={(e) => setTitle(e.target.value)} className="mt-1 w-full bg-transparent font-medium outline-none" />
      <textarea value={instruction} onChange={(e) => setInstruction(e.target.value)} rows={2} className="w-full resize-none bg-transparent text-[14px] text-muted outline-none" />
      {lens.origin && (
        <div className="mb-2 mt-0.5 rounded-xl bg-sunk/70 px-3 py-2 text-[13px]" data-origin>
          <div className="flex items-center gap-1.5 text-[12px] text-faint">
            {lens.origin.channel && <AppIcon app={lens.origin.channel} size={12} />}
            <span className="flex-1">You changed a draft to {lens.origin.person}</span>
            {lens.origin.savedToImprint && <span className="text-good">Also saved in Imprint</span>}
          </div>
          <p className="mt-1 line-clamp-2 text-muted line-through decoration-faint/60">{lens.origin.before}</p>
          <p className="mt-0.5 line-clamp-2">{lens.origin.after}</p>
        </div>
      )}
      <div className="flex gap-3 text-[13px]">
        {dirty && <button onClick={() => act("/api/rules", { kind: "lens", op: "edit", id: lens.id, title, instruction })} className="rounded-full bg-accent px-3 py-0.5 text-accent-ink">Save</button>}
        <button onClick={() => act("/api/rules", { kind: "lens", op: "toggle", id: lens.id })} className="text-muted hover:text-ink">{lens.active ? "Pause" : "Use again"}</button>
        <button onClick={() => act("/api/rules", { kind: "lens", op: "delete", id: lens.id })} className="text-muted hover:text-ink">Forget</button>
      </div>
    </div>
  );
}

const SIGNAL_NAME: Record<string, string> = {
  relationship: "Work ties from Imprint memory",
  crm: "Being in your CRM",
  close: "People you reply to fast",
  you_start: "People you write to first",
  promise: "Your due promises",
  ask: "A question in their last message",
  low_signal: "Reactions and small talk",
  stale: "Older messages",
  never_replied: "People you never replied to",
};

const SORTING = {
  live: "TypeSafe sorts recent conversations.",
  local: "Your model server sorts recent conversations.",
  subscription: "Your Claude subscription sorts recent conversations.",
  codex: "Your Codex login sorts recent conversations.",
  mock: "Sorting uses test answers.",
  off: "Simple rules in your own inbox sort your conversations.",
} as const;

const DRAFTS = {
  subscription: "Your Claude subscription writes drafts.",
  codex: "Your Codex login writes drafts.",
  api: "Anthropic writes drafts.",
  local: "Your model server writes drafts.",
  off: "Drafts are off until a model is set up (Models).",
  mock: "Drafts come from a fixed test writer (development only).",
} as const;

const Box = ({ children }: { children: React.ReactNode }) => <div className="mt-3 divide-y divide-line rounded-2xl border border-line">{children}</div>;
const Empty = ({ children }: { children: React.ReactNode }) => <p className="px-4 py-4 text-[14px] text-muted">{children}</p>;

export function Memory({ state, act, onMenu, me, tabs = TABS, title = "Memory" }: { state: Snapshot; act: Act; onMenu?: () => void; me: Me; tabs?: readonly Tab[]; title?: string }) {
  const [tab, setTab] = useState<Tab>(tabs[0]);
  const [scope, setScope] = useState<Scope>(() => [...state.lenses].filter((l) => !l.sample).sort((a, b) => b.updatedAt - a.updatedAt)[0]?.scope ?? "work");
  const lenses = state.lenses.filter((l) => l.scope === scope);
  const writing = lenses.filter((l) => l.domain === "tone");
  const deciding = lenses.filter((l) => l.domain !== "tone");
  const ongoing = state.chats.filter((c) => c.loop && ["ready", "needs_clarify", "prepping", "waiting_on"].includes(c.loop.state) && c.person.scope === scope);
  const people = state.chats.filter((c) => c.person.scope === scope && c.meta.category !== "updates");
  const learned = Object.entries(state.importanceLearned).filter(([, v]) => v);
  const scoped = tab !== "Files" && tab !== "Connected" && tab !== "Never" && tab !== "Account";

  return (
    <div className="h-full overflow-y-auto bg-surface">
      <div className="mx-auto max-w-[760px] px-5 pb-24 pt-5 md:px-8">
        <div className="flex items-center gap-2">
          {onMenu && <button onClick={onMenu} className="-ml-1 rounded-lg p-1.5 text-muted" aria-label="Menu"><Icon name="menu" size={18} /></button>}
          <h1 className="flex-1 text-[22px] font-semibold tracking-[-0.02em]">{title}</h1>
          {scoped && (
            <div className="flex rounded-full bg-sunk p-0.5 text-[13px]">
              {(["work", "personal"] as const).map((s) => (
                <button key={s} onClick={() => setScope(s)} className={`rounded-full px-3 py-1 ${scope === s ? "bg-surface shadow-sm" : "text-muted"}`}>{s === "work" ? "Work" : "Personal"}</button>
              ))}
            </div>
          )}
        </div>
        <p className="mt-1 text-muted">{tabs === TABS ? "What AInbox learned from your edits, calls and files. Work and personal never mix." : "What AInbox learned about how you write, your connected accounts and your AInbox account."}</p>
        {state.live && state.imprintConnected && (
          <p className="mt-2 flex items-center gap-1.5 text-[13px] text-muted">
            <span className={`h-1.5 w-1.5 rounded-full ${state.imprintConnected ? "bg-good" : "bg-faint"}`} />
            {state.imprintConnected ? "Connected to Imprint on this Mac: drafts read how you write and what it remembers about each person, and new rules are saved there too." : "Imprint isn't running on this Mac. Drafts use the chat and the rules below."}
          </p>
        )}
        <div className="-mx-1 mt-5 flex gap-1 overflow-x-auto pb-1">
          {tabs.map((t) => (
            <button key={t} onClick={() => setTab(t)} className={`shrink-0 rounded-full px-3 py-1 text-[13px] ${tab === t ? "bg-ink text-ground" : "text-muted hover:text-ink"}`}>{t}</button>
          ))}
        </div>

        {tab === "How you write" && scope === "work" && state.live && (
          <CompanyCard role={state.owner.role} company={state.owner.company} about={state.owner.profileMd} save={(company, about) => act("/api/onboarding/profile", { company, about })} />
        )}
        {tab === "How you write" && (
          <Box>
            {writing.map((l) => <LensCard key={l.id} lens={l} act={act} />)}
            {!writing.length && <Empty>Nothing yet. Change a draft's wording and AInbox keeps the habit here.</Empty>}
          </Box>
        )}
        {tab === "How you decide" && (
          <Box>
            {deciding.map((l) => <LensCard key={l.id} lens={l} act={act} />)}
            {!deciding.length && <Empty>Nothing yet. Change a price, a day or a CRM field and it shows up here.</Empty>}
          </Box>
        )}
        {tab === "People" && learned.length > 0 && (
          <div className="mt-3 rounded-2xl bg-sunk px-4 py-3 text-[14px]">
            <p className="text-[12px] text-faint">Learned from who you moved between Important and Other</p>
            <ul className="mt-1 space-y-0.5">{learned.map(([k, v]) => <li key={k}>{SIGNAL_NAME[k] ?? k}: counts {v > 0 ? "more" : "less"}</li>)}</ul>
          </div>
        )}
        {tab === "People" && (
          <Box>
            {people.map((c) => (
              <div key={c.person.id} className="flex items-center gap-3 px-4 py-3">
                <Avatar name={c.person.displayName} hue={c.person.hue} src={c.person.avatar} alias={c.person.alias} size={30} />
                <div className="min-w-0 flex-1">
                  <div className="font-medium"><Name name={c.person.displayName} alias={c.person.alias} /></div>
                  <div className="truncate text-[14px] text-muted">
                    {c.person.role || c.person.company ? `${c.person.role ?? "Works"}${c.person.company ? ` at ${c.person.company}` : ""}` : (relationshipFrom(c.person.memory?.facts ?? []) ?? (scope === "personal" ? "Personal contact" : "Contact"))}
                    {c.person.crmRecordId && scope === "work" ? " · in Attio" : ""}
                  </div>
                </div>
                {c.meta.reasonBy === "you" && (
                  <button
                    onClick={() => act(`/api/people/${c.person.id}/${c.meta.important ? "other" : "important"}`)}
                    className="shrink-0 rounded-full bg-sunk px-2.5 py-0.5 text-[12px] text-muted hover:text-ink"
                    title={`You chose this. Click to move to ${c.meta.important ? "Other" : "Important"}.`}
                  >
                    {c.meta.important ? "Always important" : "Always Other"}
                  </button>
                )}
                <span className="flex gap-1">{c.channels.filter((ch) => ch !== "attio").map((ch) => <AppIcon key={ch} app={ch} size={13} />)}</span>
              </div>
            ))}
            {!people.length && <Empty>Nobody here yet.</Empty>}
          </Box>
        )}
        {tab === "Ongoing" && (
          <Box>
            {ongoing.map((c) => (
              <div key={c.person.id} className="flex items-start gap-3 px-4 py-3">
                <Avatar name={c.person.displayName} hue={c.person.hue} src={c.person.avatar} alias={c.person.alias} size={30} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2"><span className="font-medium">{c.person.displayName}</span>{c.loop.decayLabel && <span className="text-[12px] text-warn">{c.loop.decayLabel}</span>}</div>
                  <div className="text-[14px] text-muted">{c.loop.state === "waiting_on" ? `${c.loop.summary}. ${c.loop.waitingLabel ?? ""}` : c.loop.summary}</div>
                </div>
              </div>
            ))}
            {!ongoing.length && <Empty>Nothing open.</Empty>}
          </Box>
        )}
        {tab === "Files" && (
          <Box>
            {state.examples.map((e) => (
              <div key={e.id} className="px-4 py-3">
                <div className="flex items-center gap-2"><AppIcon app="gdrive" size={14} /><span className="flex-1 font-medium">{e.title}</span><Saved /></div>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[13px] text-muted">{e.styleNotes.map((n) => <li key={n}>{n}</li>)}</ul>
              </div>
            ))}
            {!state.examples.length && <Empty>No past proposals yet. AInbox asks for 3 on your first deal chat.</Empty>}
          </Box>
        )}
        {tab === "Never" && (
          <Box>
            {state.neverRules.map((r) => (
              <div key={r.id} className="flex items-center gap-3 px-4 py-3">
                <span className="flex-1">{r.plainEnglish}</span>
                <span className="text-[12px] text-faint">{r.scope === "work" ? "Work" : "Personal"}</span>
                <button onClick={() => act("/api/rules", { kind: "never", op: "delete", id: r.id })} className="text-[13px] text-muted hover:text-ink">Remove</button>
              </div>
            ))}
            {!state.neverRules.length && <Empty>Nothing blocked.</Empty>}
          </Box>
        )}
        {tab === "Account" && <Account me={me} />}
        {tab === "Models" && <Models />}
        {tab === "Connected" && (
          <Box>
            {state.live && (
              <div className="flex items-center gap-3 px-4 py-3" data-row="reading">
                <div className="min-w-0 flex-1">
                  <div>{state.owner.plain ? "Just your inbox" : "Sort and draft"}</div>
                  <div className="text-[12px] text-muted">{state.owner.plain ? "Nothing leaves your own inbox to sort your conversations. Drafts only when you ask." : `${SORTING[state.setup.sorting]} ${DRAFTS[state.setup.drafts]} Nothing goes out until you press send.`}</div>
                </div>
                <button onClick={() => act("/api/onboarding/profile", { plain: !state.owner.plain })} className="shrink-0 rounded-full bg-sunk px-3 py-1 text-[12px] text-muted hover:text-ink">{state.owner.plain ? "Sort and draft" : "Switch to just my inbox"}</button>
              </div>
            )}
            {state.live && <GmailAccounts gmail={state.gmail} />}
            {state.live && (
              <div className="px-4 py-3">
                <div className="flex items-center gap-3">
                  <AppIcon app="slack" size={18} />
                  <div className="min-w-0 flex-1">
                    <div>Slack</div>
                    <div className="truncate text-[12px] text-muted">
                      {state.slack.connected ? `${state.slack.email} · your direct messages and mentions from the last 14 days` : "Reads your direct messages and the messages that mention you"}
                    </div>
                  </div>
                  {state.slack.connected && !state.slack.expired && (
                    <>
                      <button onClick={() => void fetch("/api/slack/disconnect", { method: "POST" })} className="text-[12px] text-faint hover:text-ink">Disconnect</button>
                      <span className="text-[12px] text-good">On</span>
                    </>
                  )}
                </div>
                {(!state.slack.connected || state.slack.expired) && <OAuthConnect app="slack" status={state.slack} className="mt-2.5 pl-[30px]" />}
                {state.slack.connected && state.slack.error && <p className="mt-1.5 pl-[30px] text-[12px] text-warn">{state.slack.error}</p>}
              </div>
            )}
            {(["whatsapp", "linkedin"] as const).map((ch) => (
              <div key={`b-${ch}`} className="flex items-start gap-3 px-4 py-3">
                <AppIcon app={ch} size={18} />
                <div className="min-w-0 flex-1">
                  <div>{channelName(ch)}</div>
                  <div className="truncate text-[12px] text-muted">
                    {bridgeView(state, ch)?.state === "connected" ? "One-to-one chats from the last 14 days" : ch === "whatsapp" ? "Scan a code with your phone: WhatsApp → Linked devices" : "Paste one copied request from linkedin.com"}
                  </div>
                  {state.bridges.configured && state.bridges.error && bridgeView(state, ch)?.state === "connected" && <p className="mt-1 text-[12px] text-warn">{state.bridges.error}</p>}
                </div>
                <ChatConnect ch={ch} state={state} act={act} />
              </div>
            ))}
            {state.accounts.map((a) => (
              <div key={a.provider} className="flex items-center gap-3 px-4 py-3">
                <AppIcon app={a.provider} size={18} />
                <div className="min-w-0 flex-1">
                  <div>{channelName(a.provider)}</div>
                  <div className="truncate text-[12px] text-muted">{a.via ? `${VIA[a.via]} · ` : ""}{a.detail}</div>
                </div>
                <span className={`text-[12px] ${a.status === "active" ? "text-good" : "text-faint"}`}>{a.status === "active" ? "On" : "Off"}</span>
              </div>
            ))}
          </Box>
        )}
      </div>
    </div>
  );
}

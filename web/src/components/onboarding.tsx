import { ImprintLogo } from "./ui";

import { useEffect, useState } from "react";
import type { Channel, Role } from "@/engine/types";
import type { Snapshot } from "@/engine/view";
import { CompanyFields } from "./company";
import { post } from "@/lib/api";
import { bridgeView, ChatConnect } from "./connect";
import { ASSISTANTS, backToSetup, chooseAssistant, chooseServer, ServerFields, statusLine, usable, useAssistants, type Assistant } from "./assistants";
import { AppIcon } from "./icons";
import { MailConnect } from "./mail-connect";
import { SlackSetup } from "./slack-setup";

const OAUTH = {
  slack: { name: "Slack", by: "Slack", placeholder: "http://localhost:…/api/slack/callback?…" },
} as const;

/** What the Gmail and Slack connect buttons read from either status. */
type OAuthStatus = Pick<Snapshot["slack"], "configured" | "connected" | "expired"> & { email?: string | null; viaRelay?: boolean };

export function OAuthConnect({ app, status, className = "" }: { app: keyof typeof OAUTH; status: OAuthStatus; className?: string }) {
  const [opened, setOpened] = useState(false);
  const [pasted, setPasted] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const o = OAUTH[app];
  if (!status.configured) return app === "slack" ? <SlackSetup className={className} /> : <span className={`text-[12px] text-faint ${className}`}>{o.by} sign-in isn't set up yet</span>;
  const open = async () => {
    // Desktop app: Imprint's Slack app. The sign-in opens in the owner's browser (Google sign-in to Slack
    // doesn't work inside an app window) and comes back to this computer through Imprint's relay.
    if (app === "slack" && status.viaRelay) {
      setError(null);
      const res = await fetch("/api/slack/connect?json=1", { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!body.url) return setError(body.error ?? "Couldn't start the Slack sign-in");
      window.open(body.url, "_blank");
      setOpened(true);
      return;
    }
    // Slack comes back to this page by itself (the inbox's public callback), so no new tab and
    // nothing to paste; that is also what works on a phone.
    if (app === "slack") {
      window.location.href = `/api/${app}/connect`;
      return;
    }
    window.open(`/api/${app}/connect`, "_blank");
    setOpened(true);
  };
  const finish = async () => {
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/${app}/callback`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: pasted }) });
    const body = (await res.json()) as { error?: string };
    setBusy(false);
    if (body.error) setError(body.error);
    else setPasted("");
  };
  return (
    <div className={className}>
      <button onClick={() => void open()} className="rounded-full bg-ink px-3.5 py-1.5 text-[13px] font-medium text-ground">{status.expired ? `Connect ${o.name} again` : `Connect ${o.name}`}</button>
      {app === "slack" && status.viaRelay && (
        <div className="mt-1.5 text-[11px] text-faint" data-slack-ours>
          {opened ? "Finish signing in to Slack in your browser: this updates by itself. " : ""}Uses Imprint's Slack app.
        </div>
      )}
      {error && !opened && <p className="mt-1.5 text-[12px] text-warn">{error}</p>}
      {opened && !(app === "slack" && status.viaRelay) && (
        <div className="mt-3 text-[12px] text-muted">
          <p>Sign in with {o.by} in the new tab. If it ends on a page that doesn't load, copy that page's address and paste it here.</p>
          <div className="mt-2 flex gap-2">
            <input value={pasted} onChange={(e) => setPasted(e.target.value)} placeholder={o.placeholder} className="min-w-0 flex-1 rounded-full bg-sunk px-3 py-1.5 text-[13px] text-ink outline-none" />
            <button onClick={finish} disabled={busy || !pasted.trim()} className="rounded-full bg-sunk px-3.5 py-1.5 text-[13px] text-ink disabled:opacity-40">{busy ? "Connecting…" : "Finish"}</button>
          </div>
          {error && <p className="mt-1.5 text-warn">{error}</p>}
        </div>
      )}
    </div>
  );
}

const SOURCES: { key: string; icon: Channel; name: string; how: string; action: string }[] = [
  { key: "google", icon: "gmail", name: "Email", how: "Address and password", action: "Connect" },
  { key: "granola", icon: "granola", name: "Granola", how: "Paste your key from Granola settings", action: "Save" },
  { key: "whatsapp", icon: "whatsapp", name: "WhatsApp", how: "Scan a code with your phone", action: "Show code" },
  { key: "linkedin", icon: "linkedin", name: "LinkedIn", how: "Sign in once", action: "Connect" },
  { key: "attio", icon: "attio", name: "Attio", how: "So existing deals count as work", action: "Connect" },
];

const ROLES: { key: Role; name: string; about: string }[] = [
  { key: "investor", name: "Investor", about: "Pitches, intros and portfolio founders" },
  { key: "founder", name: "Founder", about: "Investors, customers and people you hire" },
  { key: "gtm", name: "Sales and partnerships", about: "Prospects, customers and partners" },
];

const button = "rounded-full bg-accent px-6 py-3 text-[15px] font-medium text-accent-ink disabled:opacity-30";

const WHO: Record<string, string> = { live: "TypeSafe", local: "your model server", api: "Anthropic", subscription: "your Claude subscription", codex: "your Codex login" };

function sharing({ sorting, drafts }: Snapshot["setup"]): string {
  const sorter = WHO[sorting];
  const writer = WHO[drafts];
  if (sorter && sorter === writer) return `AInbox sends the text of recent conversations to ${sorter} to sort them and write drafts.`;
  const parts = [sorter && `to ${sorter} to sort them`, writer && `to ${writer} to write drafts`].filter(Boolean);
  return parts.length ? `AInbox sends the text of recent conversations ${parts.join(", and ")}.` : "AInbox sorts recent conversations and writes drafts.";
}

export function Onboarding({ state, onDone }: { state: Snapshot; onDone: () => void }) {
  const [step, setStep] = useState<"you" | "company" | "reading" | "connect" | "sample">(state.owner.name && state.owner.role ? "connect" : "you");
  const [name, setName] = useState(state.owner.name);
  const [role, setRole] = useState<Role | undefined>(state.owner.role);
  // Who reads: Claude or Codex with the owner's own subscription, what the inbox is set up with, or nobody.
  const { status: assistants, refresh: lookAgain } = useAssistants();
  const configured = (state.setup.drafts !== "off" && state.setup.drafts !== "mock") || (state.setup.sorting !== "off" && state.setup.sorting !== "mock");
  const [reader, setReader] = useState<Assistant | "server" | "setup" | "plain" | null>(null);
  const [server, setServer] = useState({ url: "", model: "", apiKey: "" });
  const [checking, setChecking] = useState(false);
  const picked = reader ?? (state.owner.plain ? "plain" : (["claude", "codex"] as const).find((a) => usable(assistants?.[a]) && assistants?.[a].signedIn) ?? (configured ? "setup" : assistants?.servers.length ? "server" : assistants ? "plain" : null));
  const [forCompany, setForCompany] = useState(true);
  const [company, setCompany] = useState(state.owner.company);
  const [about, setAbout] = useState(state.owner.profileMd);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const err = q.get("gmail_error") ?? q.get("slack_error");
    if (err) setError(err);
  }, []);

  const save = async (body: Record<string, unknown>) => {
    const res = await fetch("/api/onboarding/profile", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const out = (await res.json()) as { error?: string };
    setError(out.error ?? null);
    return !out.error;
  };

  if (step === "sample") return <SampleSetup onDone={onDone} />;

  return (
    <div className="mx-auto max-w-[560px] px-5 pb-20 pt-16 md:pt-24">
      <ImprintLogo height={24} />
      {step === "you" && (
        <div className="rise" data-step="you">
          <h1 className="mt-10 text-[34px] font-semibold leading-[1.05] tracking-[-0.03em] md:text-[44px]">Set up your inbox.</h1>
          <p className="mt-4 text-[17px] text-muted">AInbox reads your recent conversations, shows what needs you, and has drafts ready. You press send.</p>
          <label className="mt-10 block text-[13px] text-muted" htmlFor="owner-name">Your name</label>
          <input id="owner-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="First and last name" autoComplete="name" className="mt-2 w-full rounded-xl bg-surface px-4 py-3 text-[15px] outline-none" />
          <p className="mt-8 text-[13px] text-muted">What do you do?</p>
          <div className="mt-2 grid gap-2">
            {ROLES.map((r) => (
              <button key={r.key} onClick={() => setRole(r.key)} data-role={r.key} className={`rounded-xl px-4 py-3 text-left ring-1 ${role === r.key ? "bg-surface ring-ink" : "bg-surface ring-transparent hover:ring-line"}`}>
                <div className="font-medium">{r.name}</div>
                <div className="text-[13px] text-muted">{r.about}</div>
              </button>
            ))}
          </div>
          <button onClick={() => setStep("company")} disabled={!name.trim() || !role} className={`mt-8 w-full ${button}`}>Continue</button>
        </div>
      )}

      {step === "company" && (
        <div className="rise" data-step="company">
          <h1 className="mt-10 text-[34px] font-semibold leading-[1.05] tracking-[-0.03em] md:text-[44px]">Who do you write for?</h1>
          <div className="mt-10 grid gap-2">
            {[
              { on: true, title: "A company", text: "Replies can say what you do, and leave the rest for you." },
              { on: false, title: "Just me", text: "Personal conversations. Nothing to describe." },
            ].map((o) => (
              <button key={o.title} onClick={() => setForCompany(o.on)} data-company={o.on} className={`rounded-xl px-4 py-3 text-left ring-1 ${forCompany === o.on ? "bg-surface ring-ink" : "bg-surface ring-transparent hover:ring-line"}`}>
                <div className="font-medium">{o.title}</div>
                <div className="text-[13px] text-muted">{o.text}</div>
              </button>
            ))}
          </div>
          {forCompany && <CompanyFields role={role} company={company} about={about} onCompany={setCompany} onAbout={setAbout} />}
          <div className="mt-8 flex items-center gap-4">
            <button onClick={() => setStep("you")} className="text-[14px] text-muted hover:text-ink">Back</button>
            <button
              onClick={async () => (await save(forCompany ? { name, role, company, about } : { name, role, company: "", about: "" })) && setStep("reading")}
              disabled={forCompany && !company.trim()}
              className={`flex-1 ${button}`}
            >
              Continue
            </button>
          </div>
        </div>
      )}

      {step === "reading" && (
        <div className="rise" data-step="reading">
          <h1 className="mt-10 text-[34px] font-semibold leading-[1.05] tracking-[-0.03em] md:text-[44px]">Who reads your messages?</h1>
          <p className="mt-4 text-[15px] text-muted">To sort your conversations and write drafts, AInbox can use a subscription you already pay for. Up to 100 conversations sorted and 40 drafts a day.</p>
          <div className="mt-8 grid gap-2">
            {(["claude", "codex"] as const).map((a) => {
              const ok = usable(assistants?.[a]);
              return (
                <button key={a} onClick={() => ok && setReader(a)} disabled={!ok} data-reader={a} className={`rounded-xl px-4 py-3 text-left ring-1 disabled:cursor-default ${picked === a ? "bg-surface ring-ink" : "bg-surface ring-transparent enabled:hover:ring-line"}`}>
                  <div className={`font-medium ${ok ? "" : "text-muted"}`}>{ASSISTANTS[a].name}</div>
                  <div className="text-[13px] text-muted">Sorts and drafts with {ASSISTANTS[a].plan}. Your messages go to {a === "claude" ? "Anthropic" : "OpenAI"} under your own login.</div>
                  <div className={`mt-1 text-[12px] ${ok ? "text-good" : "text-faint"}`} data-reader-status>{statusLine(a, assistants?.[a])}</div>
                </button>
              );
            })}
            <div role="button" tabIndex={0} onClick={() => setReader("server")} onKeyDown={(e) => e.key === "Enter" && setReader("server")} data-reader="server" className={`cursor-pointer rounded-xl px-4 py-3 text-left ring-1 ${picked === "server" ? "bg-surface ring-ink" : "bg-surface ring-transparent hover:ring-line"}`}>
              <div className="font-medium">Your own model server</div>
              <div className="text-[13px] text-muted">Ollama, LM Studio, vLLM, llama.cpp or any provider with an OpenAI-style API. Your messages go to that address, nowhere else.</div>
              {picked === "server" && <ServerFields value={server} onChange={setServer} nearby={assistants?.servers ?? []} />}
            </div>
            {configured && (
              <button onClick={() => setReader("setup")} data-reader="setup" className={`rounded-xl px-4 py-3 text-left ring-1 ${picked === "setup" ? "bg-surface ring-ink" : "bg-surface ring-transparent hover:ring-line"}`}>
                <div className="font-medium">How this inbox is set up</div>
                <div className="text-[13px] text-muted">{sharing(state.setup)}</div>
              </button>
            )}
            <button onClick={() => setReader("plain")} data-reader="plain" className={`rounded-xl px-4 py-3 text-left ring-1 ${picked === "plain" ? "bg-surface ring-ink" : "bg-surface ring-transparent hover:ring-line"}`}>
              <div className="font-medium">Just my inbox</div>
              <div className="text-[13px] text-muted">Nothing leaves your own inbox to sort your conversations. Simple rules sort them, and AInbox writes a draft only when you ask for one.</div>
            </button>
          </div>
          {assistants && !(usable(assistants.claude) && usable(assistants.codex)) && (
            <button onClick={() => void lookAgain()} className="mt-3 text-[13px] text-muted hover:text-ink" data-look-again>Installed or signed in just now? Check again</button>
          )}
          <p className="mt-4 text-[13px] text-faint">Either way nothing goes out in your name until you press send. You can change this later in Memory, under Models.</p>
          {error && <p className="mt-3 text-[13px] text-warn" data-reader-error>{error}</p>}
          <div className="mt-8 flex items-center gap-4">
            <button onClick={() => setStep("company")} className="text-[14px] text-muted hover:text-ink">Back</button>
            <button
              onClick={async () => {
                if (!picked) return;
                setChecking(true);
                setError(null);
                // Claude or Codex for both tasks; otherwise back to how the inbox is set up (undoing a try that failed).
                const failed = picked === "claude" || picked === "codex" ? await chooseAssistant(picked) : picked === "server" ? await chooseServer(server) : await backToSetup();
                setChecking(false);
                if (failed) return setError(failed);
                if (await save({ name, role, plain: picked === "plain" })) setStep("connect");
              }}
              disabled={!picked || checking || (picked === "server" && (!server.url.trim() || !server.model.trim()))}
              className={`flex-1 ${button}`}
              data-reader-continue
            >
              {checking ? `Asking ${picked === "codex" ? "Codex" : picked === "server" ? "your model server" : "Claude"} a first question…` : "Continue"}
            </button>
          </div>
        </div>
      )}

      {step === "connect" && (
        <div className="rise" data-step="connect">
          <h1 className="mt-10 text-[34px] font-semibold leading-[1.05] tracking-[-0.03em] md:text-[44px]">Connect where you talk.</h1>
          <p className="mt-4 text-[17px] text-muted">AInbox reads the last 14 days. Connect one now and the rest whenever you like.</p>
          <div className="mt-10 divide-y divide-line rounded-2xl bg-surface">
            <MailRow gmail={state.gmail} />
            <OAuthRow app="slack" icon="slack" name="Slack" about="Your direct messages and mentions" status={state.slack} />
            {(["whatsapp", "linkedin"] as const).map((ch) => (
              <ChatRow key={ch} ch={ch} state={state} />
            ))}
          </div>
          {state.bridges.configured && (state.bridges.importing.whatsapp || state.bridges.importing.linkedin) && (
            <p className="mt-3 text-[13px] text-muted">Your chats keep arriving in the background. You can open your inbox now.</p>
          )}
          {error && <p className="mt-3 text-[13px] text-warn">{error}</p>}
          <button onClick={async () => (await save({ done: true })) && onDone()} disabled={!state.live} className={`mt-8 w-full ${button}`}>Open my inbox</button>
          <div className="mt-4 flex justify-between text-[13px]">
            <button onClick={() => setStep("reading")} className="text-muted hover:text-ink">Back</button>
            {!state.live && <button onClick={() => setStep("sample")} className="text-faint hover:text-ink">Look around a sample workspace first</button>}
          </div>
        </div>
      )}
    </div>
  );
}

function Row({ icon, name, about, children }: { icon: Channel; name: string; about: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3 px-5 py-4" data-app={icon}>
      <AppIcon app={icon} size={22} />
      <div className="min-w-0 flex-1">
        <div className="font-medium">{name}</div>
        <div className="text-[13px] text-muted">{about}</div>
      </div>
      <div className="max-w-[55%] shrink-0 text-right">{children}</div>
    </div>
  );
}

function OAuthRow({ app, icon, name, about, status }: { app: keyof typeof OAUTH; icon: Channel; name: string; about: string; status: OAuthStatus }) {
  const on = status.connected && !status.expired;
  return (
    <Row icon={icon} name={name} about={on && status.email ? status.email : about}>
      {on ? <span className="text-[13px] text-good">Connected</span> : <OAuthConnect app={app} status={status} className="text-left" />}
    </Row>
  );
}

function MailRow({ gmail }: { gmail: Snapshot["gmail"] }) {
  const [open, setOpen] = useState(false);
  const on = gmail.connected && !gmail.expired;
  return (
    <div data-app="gmail">
      <div className="flex items-start gap-3 px-5 py-4">
        <AppIcon app="gmail" size={22} />
        <div className="min-w-0 flex-1">
          <div className="font-medium">Email</div>
          <div className="text-[13px] text-muted">{on && gmail.email ? gmail.accounts.map((a) => a.email).join(", ") : "Gmail or any mailbox. Replies wait in your Drafts"}</div>
        </div>
        <div className="shrink-0">
          {on && !open ? (
            <button onClick={() => setOpen(true)} className="text-[13px] text-muted hover:text-ink">
              Add another
            </button>
          ) : (
            !open && (
              <button onClick={() => setOpen(true)} className="rounded-full bg-ink px-3.5 py-1.5 text-[13px] font-medium text-ground" data-add-mail>
                Connect
              </button>
            )
          )}
        </div>
      </div>
      {open && (
        <div className="px-5 pb-4">
          <MailConnect gmail={gmail} onDone={() => setOpen(false)} onCancel={() => setOpen(false)} />
        </div>
      )}
    </div>
  );
}

function ChatRow({ ch, state }: { ch: "whatsapp" | "linkedin"; state: Snapshot }) {
  const name = ch === "whatsapp" ? "WhatsApp" : "LinkedIn";
  const view = bridgeView(state, ch);
  return (
    <Row icon={ch} name={name} about={view?.state === "connected" ? view.name : ch === "whatsapp" ? "Scan a code with your phone" : "Paste one copied request from linkedin.com"}>
      <ChatConnect ch={ch} state={state} act={post} />
    </Row>
  );
}

function SampleSetup({ onDone }: { onDone: () => void }) {
  const [connected, setConnected] = useState<string[]>([]);
  const [granolaKey, setGranolaKey] = useState("");
  const [qr, setQr] = useState(false);
  const [steps, setSteps] = useState<string[]>([]);
  const [result, setResult] = useState<number | null>(null);
  const scanning = steps.length > 0 && result === null;

  const connect = (k: string) => {
    if (k === "whatsapp" && !qr) return setQr(true);
    setQr(false);
    setConnected((c) => [...new Set([...c, k])]);
  };

  const scan = async () => {
    setSteps(["Starting"]);
    const res = await fetch("/api/onboarding/backtest", { method: "POST" });
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        if (!line) continue;
        const msg = JSON.parse(line) as { step?: string; done?: boolean; cards?: number };
        if (msg.step) setSteps((s) => [...s.filter((x) => x !== "Starting"), msg.step!]);
        if (msg.done) setResult(msg.cards ?? 0);
      }
    }
  };

  return (
    <div className="mx-auto max-w-[560px] px-5 pb-20 pt-16 md:pt-24">
      <ImprintLogo height={24} />
      <h1 className="mt-10 text-[34px] font-semibold leading-[1.05] tracking-[-0.03em] md:text-[44px]">Open your inbox to the work already done.</h1>
      <p className="mt-4 text-[17px] text-muted">Connect where your conversations happen. AInbox reads the last 14 days and shows you the three things that need you now.</p>

      {result === null && !scanning && (
        <>
          <div className="mt-10 rounded-2xl bg-surface">
            {SOURCES.map((s) => {
              const on = connected.includes(s.key);
              return (
                <div key={s.key} className="px-5 py-3.5">
                  <div className="flex items-center gap-3">
                    <AppIcon app={s.icon} size={22} />
                    <div className="min-w-0 flex-1">
                      <div className="font-medium">{s.name}</div>
                      <div className="text-[13px] text-muted">{s.how}</div>
                    </div>
                    {s.key === "granola" && !on && (
                      <input value={granolaKey} onChange={(e) => setGranolaKey(e.target.value)} placeholder="grn_…" className="w-28 rounded-full bg-sunk px-3 py-1.5 text-[13px] outline-none" />
                    )}
                    {on ? (
                      <span className="text-[13px] text-good">Connected</span>
                    ) : (
                      <button onClick={() => connect(s.key)} className="rounded-full bg-sunk px-3.5 py-1.5 text-[13px]">{s.key === "whatsapp" && qr ? "I scanned it" : s.action}</button>
                    )}
                  </div>
                  {s.key === "whatsapp" && qr && !on && <FakeQr />}
                </div>
              );
            })}
          </div>
          <button onClick={scan} disabled={connected.length < 2} className="mt-6 w-full rounded-full bg-accent py-3 text-[15px] font-medium text-accent-ink disabled:opacity-30">
            Find what needs me
          </button>
          <p className="mt-3 text-center text-[13px] text-faint">This prototype uses a sample workspace. Nothing is sent.</p>
        </>
      )}

      {(scanning || result !== null) && (
        <div className="mt-10 space-y-2">
          {steps.map((s, i) => (
            <p key={s} className={`rise ${i === steps.length - 1 && scanning ? "text-ink" : "text-muted"}`}>{s}{i === steps.length - 1 && scanning ? "…" : ""}</p>
          ))}
          {result !== null && (
            <div className="rise pt-6">
              <p className="text-[22px] font-semibold tracking-tight">{result} things need you.</p>
              <p className="mt-1 text-muted">Drafts are ready. You press send.</p>
              <button onClick={onDone} className="mt-6 rounded-full bg-accent px-6 py-3 text-[15px] font-medium text-accent-ink">Open Ready</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function FakeQr() {
  const cells = Array.from({ length: 21 * 21 }, (_, i) => {
    const x = i % 21;
    const y = Math.floor(i / 21);
    const finder = (x < 7 && y < 7) || (x > 13 && y < 7) || (x < 7 && y > 13);
    if (finder) {
      const fx = x > 13 ? x - 14 : x;
      const fy = y > 13 ? y - 14 : y;
      return fx === 0 || fx === 6 || fy === 0 || fy === 6 || (fx > 1 && fx < 5 && fy > 1 && fy < 5);
    }
    return ((x * 7 + y * 13 + x * y) % 5) < 2;
  });
  return (
    <div className="mt-3 flex items-center gap-4 pl-9">
      <svg width="104" height="104" viewBox="0 0 21 21" className="rounded bg-white p-1">
        {cells.map((on, i) => (on ? <rect key={i} x={i % 21} y={Math.floor(i / 21)} width="1" height="1" fill="#111" /> : null))}
      </svg>
      <p className="text-[13px] text-muted">On your phone: WhatsApp, Settings, Linked devices, Link a device.</p>
    </div>
  );
}

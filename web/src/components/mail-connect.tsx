// Adding a mailbox, the way Thunderbird does it: address and password, the server settings found by
// the backend (the provider's own file, Mozilla's database, the domain's MX record, or a guess), and a
// real login over IMAP and SMTP before anything is saved. The settings can always be typed instead.
// Gmail needs an app password, or "Sign in with Google" when this inbox has its own Google client.
import { useState } from "react";
import type { Snapshot } from "@/engine/view";

type Tls = "ssl" | "starttls";
interface Server {
  host: string;
  port: number;
  tls: Tls;
}
interface Settings {
  imap: Server;
  smtp: Server;
  username: string;
  source: "known" | "provider" | "ispdb" | "mx" | "guess" | "manual";
  provider: "gmail" | "imap";
}

const SOURCE: Record<Settings["source"], string> = {
  known: "Gmail's settings",
  provider: "from your provider",
  ispdb: "from Thunderbird's database",
  mx: "from your domain's mail server",
  guess: "a guess, checked when you connect",
  manual: "typed by you",
};

const input = "w-full min-w-0 rounded-lg border border-line bg-sunk px-2.5 py-1.5 text-[13px] text-ink outline-none focus:border-ink";
const looksLikeEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());

function ServerFields({ label, value, onChange }: { label: string; value: Server; onChange: (s: Server) => void }) {
  return (
    <div>
      <div className="mb-0.5 text-[12px] text-muted">{label}</div>
      <div className="flex gap-1.5">
        <input aria-label={`${label} server`} value={value.host} onChange={(e) => onChange({ ...value, host: e.target.value.trim() })} placeholder="imap.example.com" className={`${input} flex-[3]`} />
        <input aria-label={`${label} port`} value={value.port || ""} onChange={(e) => onChange({ ...value, port: Number(e.target.value.replace(/\D/g, "")) })} inputMode="numeric" className={`${input} w-16 flex-none`} />
        <select aria-label={`${label} security`} value={value.tls} onChange={(e) => onChange({ ...value, tls: e.target.value as Tls })} className={`${input} w-[104px] flex-none`}>
          <option value="ssl">SSL/TLS</option>
          <option value="starttls">STARTTLS</option>
        </select>
      </div>
    </div>
  );
}

/** The form. `email` prefilled for "Connect again"; `onDone` after a successful connect. */
export function MailConnect({ gmail, email: initial = "", onDone, onCancel }: { gmail: Snapshot["gmail"]; email?: string; onDone?: () => void; onCancel?: () => void }) {
  const [email, setEmail] = useState(initial);
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [found, setFound] = useState<Settings | null>(null);
  const [lookedFor, setLookedFor] = useState("");
  const [manual, setManual] = useState<Settings | null>(null);
  const [busy, setBusy] = useState<"discover" | "connect" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const call = async <T,>(action: string, body: unknown): Promise<T & { error?: string }> => {
    const res = await fetch(`/api/gmail/${action}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return (await res.json().catch(() => ({ error: `Something went wrong (${res.status})` }))) as T & { error?: string };
  };

  const discover = async (address = email) => {
    const e = address.trim().toLowerCase();
    if (!looksLikeEmail(e) || e === lookedFor) return;
    setLookedFor(e);
    setBusy("discover");
    const r = await call<{ settings?: Settings }>("discover", { email: e });
    setBusy(null);
    if (r.settings) {
      setFound(r.settings);
      setManual(null);
    }
  };

  const connect = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setError(null);
    setBusy("connect");
    const r = await call<{ email?: string }>("connect", { email: email.trim(), password, name: name.trim() || undefined, ...(manual ? { settings: manual } : {}) });
    setBusy(null);
    if (r.error) return setError(r.error);
    setPassword("");
    onDone?.();
  };

  const shown = manual ?? found;
  const isGmail = shown?.provider === "gmail" || /@(gmail|googlemail)\.com$/i.test(email.trim());

  return (
    <form onSubmit={(e) => void connect(e)} className="space-y-2.5 text-left" data-mail-connect>
      <label className="block">
        <span className="mb-0.5 block text-[12px] text-muted">Email address</span>
        <input value={email} onChange={(e) => setEmail(e.target.value)} onBlur={() => void discover()} type="email" autoComplete="email" autoCapitalize="none" placeholder="you@example.com" className={input} name="mail-email" autoFocus={!initial} />
      </label>
      <label className="block">
        <span className="mb-0.5 block text-[12px] text-muted">{isGmail ? "App password" : "Password"}</span>
        <input value={password} onChange={(e) => setPassword(e.target.value)} type="password" autoComplete="current-password" className={input} name="mail-password" autoFocus={!!initial} />
      </label>
      {isGmail && (
        <p className="text-[12px] text-muted" data-gmail-hint>
          Gmail doesn't take your normal password here. Make an app password at{" "}
          <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer" className="text-ink underline">
            myaccount.google.com/apppasswords
          </a>{" "}
          (2-Step Verification has to be on) and paste it.
          {gmail.googleSignIn && (
            <>
              {" "}Or{" "}
              <a href={`/api/gmail/google${looksLikeEmail(email) ? `?hint=${encodeURIComponent(email.trim())}` : ""}`} className="text-ink underline" data-google-signin>
                sign in with Google
              </a>
              .
            </>
          )}
        </p>
      )}
      {!initial && (
        <label className="block">
          <span className="mb-0.5 block text-[12px] text-muted">Your name on emails (optional)</span>
          <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" className={input} name="mail-name" />
        </label>
      )}

      {busy === "discover" && <p className="text-[12px] text-faint">Looking up the server settings…</p>}
      {shown && !manual && (
        <p className="text-[12px] text-muted" data-found>
          {shown.imap.host}:{shown.imap.port} and {shown.smtp.host}:{shown.smtp.port}, {SOURCE[shown.source]}.{" "}
          <button type="button" onClick={() => setManual({ ...shown, source: "manual" })} className="text-ink underline">
            Change
          </button>
        </p>
      )}
      {!shown && !manual && looksLikeEmail(email) && busy !== "discover" && lookedFor && (
        <button type="button" onClick={() => setManual({ imap: { host: "", port: 993, tls: "ssl" }, smtp: { host: "", port: 465, tls: "ssl" }, username: email.trim(), source: "manual", provider: "imap" })} className="text-[12px] text-ink underline">
          Type the server settings
        </button>
      )}
      {manual && (
        <div className="space-y-2 rounded-xl bg-sunk/60 p-2.5" data-manual>
          <ServerFields label="Incoming (IMAP)" value={manual.imap} onChange={(imap) => setManual({ ...manual, imap })} />
          <ServerFields label="Outgoing (SMTP)" value={manual.smtp} onChange={(smtp) => setManual({ ...manual, smtp })} />
          <label className="block">
            <span className="mb-0.5 block text-[12px] text-muted">Login name</span>
            <input value={manual.username} onChange={(e) => setManual({ ...manual, username: e.target.value })} autoCapitalize="none" className={input} />
          </label>
          <button type="button" onClick={() => setManual(null)} className="text-[12px] text-faint hover:text-ink">
            {found ? "Use the settings found" : "Cancel"}
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3 pt-0.5">
        <button disabled={busy !== null || !looksLikeEmail(email) || !password} className="rounded-full bg-ink px-3.5 py-1.5 text-[13px] font-medium text-ground disabled:opacity-40" data-connect>
          {busy === "connect" ? "Checking with the server…" : initial ? "Connect again" : "Connect"}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel} className="text-[12px] text-faint hover:text-ink">
            Cancel
          </button>
        )}
      </div>
      {error && (
        <p className="text-[12px] text-warn" data-connect-error>
          {error}
        </p>
      )}
      <p className="text-[11px] text-faint">To find the settings, Imprint asks your mail provider, then Thunderbird's public database (with only your domain). The password stays in this inbox's data folder and is used only to read and send your mail.</p>
    </form>
  );
}

/** A button that opens the form in place. */
export function AddMailAccount({ gmail, label, className = "" }: { gmail: Snapshot["gmail"]; label: string; className?: string }) {
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <button onClick={() => setOpen(true)} className={`rounded-full bg-ink px-3.5 py-1.5 text-[13px] font-medium text-ground ${className}`} data-add-mail>
        {label}
      </button>
    );
  return (
    <div className={className}>
      <MailConnect gmail={gmail} onDone={() => setOpen(false)} onCancel={() => setOpen(false)} />
    </div>
  );
}

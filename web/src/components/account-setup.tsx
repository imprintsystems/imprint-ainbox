// The desktop app's first launch ("Run it on this computer"), before setting up the inbox:
//   1. Create your account: Google, in the browser (the computer isn't linked; phone access comes later,
//      by choosing the code in Settings). Or "I don't want to connect nor receive emails".
//   2. After skipping: an email to get emails from us, or not. Then the app.
// Never shown on a server or on the phone (the backend says which step: Snapshot.accountStep).
import { useEffect, useState } from "react";
import { ImprintLogo } from "./ui";

const button = "rounded-full bg-accent px-6 py-3 text-[15px] font-medium text-accent-ink disabled:opacity-30";
const quiet = "text-[13px] text-faint underline hover:text-ink";

async function post(action: string, body: unknown = {}) {
  const res = await fetch(`/api/remote/${action}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  const out = ((await res?.json().catch(() => ({}))) ?? {}) as { url?: string; error?: string };
  return res?.ok ? out : { ...out, error: out.error ?? "Couldn't reach Imprint's service. Check your connection, or skip for now." };
}

export function AccountSetup({ step, onChanged }: { step: "account" | "email"; onChanged: () => void }) {
  return (
    <div className="mx-auto max-w-[560px] px-5 pb-20 pt-16 md:pt-24">
      <ImprintLogo height={24} />
      {step === "account" ? <CreateAccount onChanged={onChanged} /> : <GiveEmail onChanged={onChanged} />}
    </div>
  );
}

function CreateAccount({ onChanged }: { onChanged: () => void }) {
  const [opened, setOpened] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Waiting for the sign-in in the browser: the backend notices it; look every 2 s.
  useEffect(() => {
    if (!opened) return;
    const t = setInterval(onChanged, 2000);
    return () => clearInterval(t);
  }, [opened, onChanged]);

  const signUp = async () => {
    setBusy(true);
    setError(null);
    const out = await post("signup");
    setBusy(false);
    if (out.error || !out.url) return setError(out.error ?? "Couldn't start");
    setOpened(out.url);
    window.open(out.url, "_blank");
  };
  const skip = async () => {
    await post("skip");
    onChanged();
  };

  return (
    <div className="rise" data-step="account">
      <h1 className="mt-10 text-[34px] font-semibold leading-[1.05] tracking-[-0.03em] md:text-[44px]">Create your account.</h1>
      <p className="mt-4 text-[17px] text-muted">So we can tell you about Imprint, and so you can reach this inbox from your phone later. Your messages stay on this computer.</p>
      {opened ? (
        <p className="mt-10 text-[15px] text-muted" data-signing-up>
          Sign in with Google in your browser, then confirm. This page goes on by itself.{" "}
          <a href={opened} target="_blank" rel="noreferrer" className="text-ink underline">
            Open it again
          </a>
        </p>
      ) : (
        <button onClick={() => void signUp()} disabled={busy} className={`mt-10 w-full ${button}`} data-signup>
          {busy ? "Opening…" : "Sign in with Google"}
        </button>
      )}
      {error && <p className="mt-3 text-[13px] text-warn">{error}</p>}
      <p className="mt-10 text-center">
        <button onClick={() => void skip()} className={quiet} data-skip-account>
          I don't want to connect nor receive emails
        </button>
      </p>
    </div>
  );
}

function GiveEmail({ onChanged }: { onChanged: () => void }) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (value: string) => {
    setBusy(true);
    setError(null);
    const out = await post("email", { email: value });
    setBusy(false);
    if (out.error) return setError(out.error);
    onChanged();
  };
  return (
    <form
      className="rise"
      data-step="email"
      onSubmit={(e) => {
        e.preventDefault();
        void send(email);
      }}
    >
      <h1 className="mt-10 text-[34px] font-semibold leading-[1.05] tracking-[-0.03em] md:text-[44px]">Get emails from us?</h1>
      <p className="mt-4 text-[17px] text-muted">We'll email you about Imprint: news and what's new. Unsubscribe anytime. Imprint updates itself either way.</p>
      <label className="mt-10 block text-[13px] text-muted" htmlFor="news-email">
        Your email
      </label>
      <input id="news-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" className="mt-2 w-full rounded-xl bg-surface px-4 py-3 text-[15px] outline-none" />
      <button disabled={busy || !email.trim()} className={`mt-8 w-full ${button}`} data-give-email>
        {busy ? "Saving…" : "Yes, email me"}
      </button>
      {error && <p className="mt-3 text-[13px] text-warn">{error}</p>}
      <p className="mt-10 text-center">
        <button type="button" onClick={() => void send("")} className={quiet} data-no-email>
          No thanks
        </button>
      </p>
    </form>
  );
}

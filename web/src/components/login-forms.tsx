// The login forms: the shared frame and fields, and the change of login and password
// (whole screen the first time, a box in Memory → Account after that).
import { useState } from "react";
import { send, type Me } from "@/lib/api";

export function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh items-center justify-center px-6" style={{ paddingTop: "env(safe-area-inset-top)" }}>
      <div className="w-full max-w-sm text-center">
        <img src="/icon.svg" alt="" className="mx-auto mb-6 h-12 w-12 rounded-xl" />
        {children}
      </div>
    </div>
  );
}

const input = "w-full rounded-xl border border-line bg-surface px-3.5 py-2.5 text-[15px] text-ink outline-none focus:border-ink";

export function Field({ label, ...props }: { label: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="block text-left">
      <span className="mb-1 block text-[13px] text-muted">{label}</span>
      <input className={input} {...props} />
    </label>
  );
}

/** New login and password. `first`: the whole screen, nothing else is reachable until it's done. */
export function ChangeLogin({ me, first, onDone }: { me: Me; first?: boolean; onDone: (me: Me) => void }) {
  const [current, setCurrent] = useState(first ? "admin" : "");
  const [login, setLogin] = useState(first ? "" : me.login);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password !== again) return setProblem("The two passwords are different");
    setBusy(true);
    const r = await send<Me>("/auth/password", { current, login: login.trim(), password });
    setBusy(false);
    if (!r.ok) return setProblem(r.error);
    setProblem(null);
    setSaved(true);
    setPassword("");
    setAgain("");
    setCurrent("");
    onDone(r.data);
  };

  const form = (
    <form onSubmit={(e) => void submit(e)} className="space-y-3" data-change-login>
      {!first && <Field label="Current password" type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" name="current" />}
      <Field label="New login" value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username" autoCapitalize="none" autoFocus={first} name="new-login" />
      <Field label="New password (10 characters or more)" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" name="new-password" />
      <Field label="New password again" type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" name="new-password-again" />
      <button disabled={busy || !login || !password || !again || (!first && !current)} className="mt-2 w-full rounded-full bg-ink px-5 py-2.5 text-[15px] font-medium text-ground disabled:opacity-40">
        {first ? "Save and open my inbox" : "Change"}
      </button>
      {problem && <p className="text-[13px] text-warn" data-change-error>{problem}</p>}
      {saved && !first && <p className="text-[13px] text-good">Changed. Other devices are signed out.</p>}
    </form>
  );

  if (!first) return form;
  return (
    <Frame>
      <h1 className="text-[20px] font-semibold">Choose your own login</h1>
      <p className="mt-2 mb-6 text-[15px] text-muted">Anyone who reaches this page could still sign in with admin and admin. Pick a login and password only you know.</p>
      {form}
      <p className="mt-6 text-[13px] text-faint">
        <button onClick={() => void fetch("/auth/logout", { method: "POST" }).then(() => window.location.reload())} className="underline hover:text-ink">
          Sign out
        </button>
      </p>
    </Frame>
  );
}

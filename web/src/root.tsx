// Before the inbox: sign in with the owner's login and password. The very first time (admin/admin),
// the login and password must be changed before anything else.
import { useCallback, useEffect, useState } from "react";
import { App } from "./components/app";
import { ChangeLogin, Field, Frame } from "./components/login-forms";
import { getMe, send, SIGNED_OUT, type Me } from "./lib/api";
import { desktop, desktopSettings } from "./lib/desktop";

export function Root() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setMe(await getMe());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
    const out = () => void load();
    window.addEventListener(SIGNED_OUT, out);
    return () => window.removeEventListener(SIGNED_OUT, out);
  }, [load]);

  if (me === undefined && !error) return <div className="min-h-dvh" />;
  if (!me) return <SignIn error={error} onDone={setMe} />;
  if (me.mustChange) return <ChangeLogin me={me} first onDone={setMe} />;
  return <App me={me} />;
}

function SignIn({ error, onDone }: { error: string | null; onDone: (me: Me) => void }) {
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const r = await send<Me>("/auth/login", { login: login.trim(), password });
    setBusy(false);
    if (r.ok) onDone(r.data);
    else setProblem(r.error);
  };

  return (
    <Frame>
      <h1 className="text-[22px] font-semibold">Imprint</h1>
      <p className="mt-2 text-[15px] text-muted">The inbox that knows how you work. Email, WhatsApp, LinkedIn and Slack in one place, with replies ready before you open it.</p>
      <form onSubmit={(e) => void submit(e)} className="mt-8 space-y-3" data-signin>
        <Field label="Login" value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username" autoCapitalize="none" autoFocus name="login" />
        <Field label="Password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" name="password" />
        <button disabled={busy || !login || !password} className="mt-2 w-full rounded-full bg-ink px-5 py-2.5 text-[15px] font-medium text-ground disabled:opacity-40">
          Sign in
        </button>
      </form>
      {(problem ?? error) && <p className="mt-4 text-[13px] text-warn" data-signin-error>{problem ?? error}</p>}
      <p className="mt-8 text-[12px] text-faint">First time? Sign in with admin and admin, then pick your own.</p>
      <ChangeSetup />
    </Frame>
  );
}

/** In the desktop app, signed out of a server: the way back to the setup (this computer, or another server). */
function ChangeSetup() {
  const [app, setApp] = useState(false);
  useEffect(() => void desktopSettings().then((s) => setApp(!!s)), []);
  if (!app) return null;
  return (
    <p className="mt-3 text-[12px] text-faint" data-change-setup>
      Not this inbox?{" "}
      <button onClick={() => void desktop.changeSetup()} className="text-muted underline underline-offset-2 hover:text-ink">
        Change setup…
      </button>
    </p>
  );
}

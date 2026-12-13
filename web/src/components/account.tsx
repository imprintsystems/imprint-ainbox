// Memory → Account: the desktop app's settings (in its window only), who is signed in, change the login
// and password, access for Claude Code, sign out.
import { useCallback, useEffect, useState } from "react";
import { SIGNED_OUT, type Me } from "@/lib/api";
import { desktop, desktopSettings, type DesktopSettings } from "@/lib/desktop";
import { ChangeLogin } from "./login-forms";
import { PhoneAccess } from "./phone-access";

interface Key {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
}

function Box({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-6">
      <h3 className="mb-2 px-1 text-[13px] font-medium text-muted">{title}</h3>
      <div className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">{children}</div>
    </section>
  );
}

function Switch({ on, onChange, label }: { on: boolean; onChange: (on: boolean) => void; label: string }) {
  return (
    <button onClick={() => onChange(!on)} role="switch" aria-checked={on} aria-label={label} className="shrink-0 p-1">
      <span className={`relative block h-4 w-7 rounded-full transition-colors ${on ? "bg-ink" : "bg-ink/15"}`}>
        <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-surface transition-all ${on ? "left-3.5" : "left-0.5"}`} />
      </span>
    </button>
  );
}

function Setting({ title, about, children }: { title: string; about: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div>{title}</div>
        <div className="truncate text-[12px] text-muted">{about}</div>
      </div>
      {children}
    </div>
  );
}

/** The desktop app's own settings, the same as its menu: shown only inside the app's window. */
function DesktopApp() {
  const [s, setS] = useState<DesktopSettings | null>(null);
  const load = useCallback(() => void desktopSettings().then(setS), []);
  useEffect(load, [load]);
  // The update check runs in the app: look again until it has an answer.
  useEffect(() => {
    if (!s?.update?.endsWith("…")) return;
    const t = setTimeout(load, 1500);
    return () => clearTimeout(t);
  }, [s, load]);
  if (!s) return null;
  const local = s.mode === "local";
  const host = s.serverUrl ? new URL(s.serverUrl).host : "";
  const after = (p: Promise<unknown>) => void p.then(load, load);

  return (
    <Box title="This app">
      <div data-desktop-app>
        <Setting title={local ? "Runs on this computer" : "Shows your server's inbox"} about={local ? "Keep the app open to get your messages" : host}>
          <button onClick={() => void desktop.changeSetup()} className="rounded-full bg-sunk px-3.5 py-1.5 text-[13px] text-ink" data-change-setup>
            Change setup…
          </button>
        </Setting>
        {local && (
          <Setting title="Test mode" about={s.testMode ? "On: nothing is sent, replies stay here" : "Off: Send sends"}>
            <Switch on={s.testMode} label="Test mode" onChange={(on) => after(desktop.setTestMode(on))} />
          </Setting>
        )}
        <Setting title="Start at login" about="Messages arrive only while the app runs">
          <Switch on={s.startAtLogin} label="Start at login" onChange={(on) => after(desktop.setStartAtLogin(on))} />
        </Setting>
        <Setting title={`Version ${s.version}`} about={s.update && s.update !== "Check for updates" ? s.update : "Updates install in the background"}>
          <button onClick={() => after(desktop.checkUpdates())} disabled={!!s.update?.endsWith("…")} className="rounded-full bg-sunk px-3.5 py-1.5 text-[13px] text-ink disabled:opacity-50">
            Check for updates
          </button>
        </Setting>
      </div>
    </Box>
  );
}

export function Account({ me }: { me: Me }) {
  const [keys, setKeys] = useState<Key[]>([]);
  const [fresh, setFresh] = useState<{ name: string; key: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await fetch("/me/keys", { cache: "no-store" });
    if (r.ok) setKeys(((await r.json()) as { keys: Key[] }).keys);
  }, []);
  useEffect(() => void load(), [load]);

  const addKey = async () => {
    setError(null);
    const r = await fetch("/me/keys", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Claude Code" }) });
    if (r.ok) setFresh((await r.json()) as { name: string; key: string });
    else setError(((await r.json().catch(() => ({}))) as { error?: string }).error ?? "Couldn't make a key");
    void load();
  };
  const revoke = async (id: string) => {
    await fetch(`/me/keys/${id}/revoke`, { method: "POST" });
    void load();
  };
  const command = fresh && `claude mcp add --transport http imprint ${window.location.origin}/mcp --header "Authorization: Bearer ${fresh.key}"`;

  return (
    <div data-account>
      <DesktopApp />

      <Box title="Signed in">
        <div className="flex items-center gap-3 px-4 py-3">
          <div className="min-w-0 flex-1">
            <div data-login>{me.phone ? "Your inbox, from your phone" : me.local ? "This computer" : me.login}</div>
            <div className="truncate text-[12px] text-muted">{me.phone ? "It runs on your computer: keep the Imprint app open there" : me.local ? "Runs in the Imprint app: keep it open to get your messages" : "This inbox runs on your own machine"}</div>
          </div>
          {!me.local && <button onClick={() => void fetch("/auth/logout", { method: "POST" }).then(() => window.location.assign("/"))} className="text-[13px] text-muted hover:text-ink">Sign out</button>}
          {me.phone && <button onClick={() => window.dispatchEvent(new Event("imprint:phone-signout"))} className="text-[13px] text-muted hover:text-ink">Sign out of this phone</button>}
        </div>
      </Box>

      {!me.local && (
        <Box title="Login and password">
          <div className="px-4 py-3">
            <ChangeLogin me={me} onDone={() => window.dispatchEvent(new Event(SIGNED_OUT))} />
          </div>
        </Box>
      )}

      {me.local && !me.phone && (
        <Box title="Your phone">
          <PhoneAccess />
        </Box>
      )}

      {!me.phone && (
        <Box title="Use Imprint from Claude Code">
          <div className="px-4 py-3 text-[13px] text-muted">
            Claude Code (or Codex) on your computer can read your inbox and prepare drafts here. It can't send: every draft waits for you in Imprint.
            <div className="mt-2.5">
              <button onClick={() => void addKey()} className="rounded-full bg-ink px-3.5 py-1.5 text-[13px] font-medium text-ground" data-new-key>New access key</button>
            </div>
            {error && <p className="mt-1.5 text-[12px] text-warn">{error}</p>}
            {command && (
              <div className="mt-3" data-key-command>
                <p className="text-[12px]">Run this once in your terminal. The key is shown only now.</p>
                <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-sunk px-3 py-2 font-mono text-[11px] text-ink">{command}</pre>
                <button onClick={() => void navigator.clipboard?.writeText(command)} className="mt-1 text-[12px] text-faint hover:text-ink">Copy</button>
              </div>
            )}
          </div>
          {keys.map((k) => (
            <div key={k.id} className="flex items-center gap-3 px-4 py-2.5 text-[13px]" data-key={k.id}>
              <div className="min-w-0 flex-1">
                <div>{k.name}</div>
                <div className="text-[12px] text-faint">Made {new Date(k.createdAt).toLocaleDateString()} · {k.lastUsedAt ? `last used ${new Date(k.lastUsedAt).toLocaleString()}` : "not used yet"}</div>
              </div>
              <button onClick={() => void revoke(k.id)} className="text-[12px] text-faint hover:text-ink">Turn off</button>
            </div>
          ))}
        </Box>
      )}

      <Box title="Your data">
        <div className="px-4 py-3 text-[13px] text-muted">
          Everything (chats, drafts, what Imprint learned, your sign-ins to WhatsApp, LinkedIn, your mailboxes and Slack) stays in this inbox's data folder on your machine. Back up that folder to keep it; delete it to start over.
        </div>
      </Box>
    </div>
  );
}

// Memory → Account → Your phone (desktop app's own inbox): link this computer to an Imprint account,
// choose the inbox password, see the phones, sign them out, turn it off. The phone then opens the
// inbox on the website, signs in with Google and types the inbox password once.
import { useCallback, useEffect, useState } from "react";

interface Remote {
  available: boolean;
  linked: boolean;
  email: string | null;
  linking: { url: string } | null;
  hasPassword: boolean;
  connected: boolean;
  phones: { label: string; at: number }[];
  error: string | null;
  website: string;
}

const input = "w-full rounded-lg border border-line bg-sunk px-2.5 py-1.5 text-[13px] text-ink outline-none focus:border-ink";
const button = "rounded-full bg-ink px-3.5 py-1.5 text-[13px] font-medium text-ground disabled:opacity-40";

function PasswordForm({ change, onSaved }: { change: boolean; onSaved: (r: Remote) => void }) {
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pw !== again) return setError("The two passwords are different");
    setBusy(true);
    setError(null);
    const res = await fetch("/api/remote/password", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: pw }) });
    const body = (await res.json().catch(() => ({}))) as Remote & { error?: string };
    setBusy(false);
    if (!res.ok) return setError(body.error ?? "Couldn't save");
    setPw("");
    setAgain("");
    onSaved(body);
  };
  return (
    <form onSubmit={(e) => void save(e)} className="mt-2.5 space-y-2" data-inbox-password>
      <p className="text-[12px]">
        {change ? "A new inbox password. Phones already set up keep working." : "Choose an inbox password. Your phone asks for it once. We never see it, and we can't read your inbox without it, so we can't reset it either: if you forget it, choose a new one here."}
      </p>
      <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="Inbox password (12 characters or more)" autoComplete="new-password" className={input} name="inbox-password" />
      <input type="password" value={again} onChange={(e) => setAgain(e.target.value)} placeholder="Again" autoComplete="new-password" className={input} name="inbox-password-again" />
      <button disabled={busy || !pw || !again} className={button}>
        {busy ? "Locking the key…" : "Save"}
      </button>
      {error && <p className="text-[12px] text-warn">{error}</p>}
    </form>
  );
}

export function PhoneAccess() {
  const [r, setR] = useState<Remote | null>(null);
  const [changing, setChanging] = useState(false);
  const [confirm, setConfirm] = useState<"new-key" | "off" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/remote/state", { cache: "no-store" });
    if (res.ok) setR((await res.json()) as Remote);
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 3000);
    return () => clearInterval(t);
  }, [load]);

  const act = async (action: string) => {
    setError(null);
    const res = await fetch(`/api/remote/${action}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    const body = (await res.json().catch(() => ({}))) as Remote & { url?: string; error?: string };
    if (!res.ok) return setError(body.error ?? "Something went wrong");
    // Linking: the sign-in happens in the browser (the app opens links there).
    if (action === "link" && body.url) window.open(body.url, "_blank");
    setConfirm(null);
    await load();
  };

  if (!r?.available) return null;
  return (
    <div className="px-4 py-3 text-[13px] text-muted" data-phone-access>
      {!r.linked && (
        <>
          Open your inbox on your phone, wherever you are, while this computer is on. Everything between them is encrypted with your inbox password: our relay passes it along but can't read it.
          <div className="mt-2.5">
            {r.linking ? (
              <p className="text-[12px]" data-linking>
                Waiting for you to sign in and approve in your browser…{" "}
                <a href={r.linking.url} target="_blank" rel="noreferrer" className="text-ink underline">
                  Open it again
                </a>
              </p>
            ) : (
              <button onClick={() => void act("link")} className={button} data-turn-on>
                Turn on (sign in with Google)
              </button>
            )}
          </div>
        </>
      )}
      {r.linked && !r.hasPassword && (
        <>
          Linked to {r.email}. One last step:
          <PasswordForm change={false} onSaved={setR} />
        </>
      )}
      {r.linked && r.hasPassword && (
        <>
          <div className="flex items-center gap-2" data-phone-ready>
            <span className={`h-2 w-2 rounded-full ${r.connected ? "bg-good" : "bg-faint"}`} />
            <span className="text-ink">{r.connected ? "Your phone can reach this inbox" : "Connecting to the relay…"}</span>
          </div>
          <p className="mt-1.5">
            On your phone, open{" "}
            <a href={r.website} target="_blank" rel="noreferrer" className="text-ink underline">
              {r.website.replace(/^https?:\/\//, "")}
            </a>
            , sign in as {r.email} and type your inbox password once.
          </p>
          {r.phones.length > 0 && (
            <ul className="mt-2 space-y-0.5 text-[12px]" data-phones>
              {r.phones.map((p) => (
                <li key={p.label}>
                  {p.label} · last opened {new Date(p.at).toLocaleString()}
                </li>
              ))}
            </ul>
          )}
          <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-[12px]">
            <button onClick={() => setChanging((c) => !c)} className="text-faint hover:text-ink">
              Change the inbox password
            </button>
            <button onClick={() => setConfirm("new-key")} className="text-faint hover:text-ink">
              Sign every phone out
            </button>
            <button onClick={() => setConfirm("off")} className="text-faint hover:text-ink">
              Turn off
            </button>
          </div>
          {changing && <PasswordForm change onSaved={(x) => (setR(x), setChanging(false))} />}
          {confirm && (
            <div className="mt-2 text-[12px]">
              {confirm === "new-key" ? "Every phone, a lost one too, will need the inbox password again." : "Your phones can't reach this inbox anymore, and your account forgets this computer."}{" "}
              <button onClick={() => void act(confirm)} className="text-warn underline">
                {confirm === "new-key" ? "Sign them out" : "Turn off"}
              </button>{" "}
              <button onClick={() => setConfirm(null)} className="text-faint hover:text-ink">
                Cancel
              </button>
            </div>
          )}
        </>
      )}
      {(r.error || error) && <p className="mt-1.5 text-[12px] text-warn">{error ?? r.error}</p>}
    </div>
  );
}

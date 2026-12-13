// Connect WhatsApp (QR code from the inbox's own bridge) and LinkedIn (a copied request from linkedin.com).
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import type { Snapshot } from "@/engine/view";
import type { ApiResult } from "@/lib/api";
import type { LoginView } from "@/lib/api-types-shim";

type Act = (url: string, body?: unknown) => Promise<ApiResult>;
type Ch = "whatsapp" | "linkedin";

const NAME: Record<Ch, string> = { whatsapp: "WhatsApp", linkedin: "LinkedIn" };

export function bridgeView(state: Snapshot, ch: Ch): LoginView | null {
  return state.bridges.configured ? state.bridges[ch] : null;
}

function Qr({ data }: { data: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void QRCode.toDataURL(data, { margin: 1, width: 232, color: { dark: "#000000", light: "#ffffff" } }).then((u) => live && setSrc(u));
    return () => {
      live = false;
    };
  }, [data]);
  return <div className="inline-block rounded-xl bg-white p-2">{src ? <img src={src} alt="WhatsApp code" width={232} height={232} data-qr /> : <div className="h-[232px] w-[232px]" />}</div>;
}

/** Follows a WhatsApp login while it waits for the phone; returns the latest view. */
function useLogin(ch: Ch, start: LoginView | null) {
  const [view, setView] = useState<LoginView | null>(start);
  useEffect(() => setView(start), [start?.state]); // eslint-disable-line react-hooks/exhaustive-deps
  const waiting = view && (view.state === "starting" || view.state === "queued" || view.state === "qr");
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(async () => {
      const r = await fetch(`/api/connect/${ch}/status`, { cache: "no-store" }).catch(() => null);
      if (r?.ok) setView((await r.json()) as LoginView);
    }, 2000);
    return () => clearInterval(t);
  }, [ch, waiting]);
  return [view, setView] as const;
}

export function ChatConnect({ ch, state, act }: { ch: Ch; state: Snapshot; act: Act }) {
  const [view, setView] = useLogin(ch, bridgeView(state, ch));
  const [open, setOpen] = useState(false);
  const [curl, setCurl] = useState("");
  const [busy, setBusy] = useState(false);
  if (!state.bridges.configured) return <span className="text-[12px] text-faint">Not available yet</span>;

  const run = async (action: string, body?: unknown) => {
    setBusy(true);
    try {
      const r = await act(`/api/connect/${ch}/${action}`, body);
      const login = (r as ApiResult & { login?: LoginView }).login;
      if (login) setView(login);
      if (action === "disconnect") setView({ state: "idle" });
    } finally {
      setBusy(false);
    }
  };

  if (view?.state === "connected")
    return (
      <span className="flex items-center justify-end gap-3" data-connected={ch}>
        {state.bridges.importing[ch] ? (
          <span className="text-[13px] text-muted" data-importing={ch}>Importing your chats…</span>
        ) : (
          <span className="text-[13px] text-good">Connected{view.name ? ` · ${view.name}` : ""}</span>
        )}
        <button onClick={() => void run("disconnect")} className="text-[12px] text-faint hover:text-ink">Disconnect</button>
      </span>
    );

  if (ch === "whatsapp") {
    if (view?.state === "queued" || view?.state === "starting" || view?.state === "qr")
      return (
        <div className="text-left" data-login="whatsapp">
          {view.state === "qr" && view.qr ? (
            <>
              <Qr data={view.qr} />
              <p className="mt-2 max-w-[260px] text-[13px] text-muted">On your phone: WhatsApp → Settings → Linked devices → Link a device, then scan this code.</p>
            </>
          ) : (
            <p className="max-w-[260px] text-[13px] text-muted">{view.state === "queued" ? view.reason : "Getting a code from WhatsApp…"}</p>
          )}
          <button onClick={() => void run("cancel")} className="mt-2 text-[12px] text-faint hover:text-ink">Cancel</button>
        </div>
      );
    return (
      <span className="flex flex-col items-end gap-1">
        <button disabled={busy} onClick={() => void run("start")} className="rounded-full bg-ink px-3.5 py-1.5 text-[13px] font-medium text-ground disabled:opacity-50">Connect WhatsApp</button>
        {view?.state === "failed" && <span className="text-[12px] text-warn">{view.error}</span>}
      </span>
    );
  }

  if (!open)
    return (
      <span className="flex flex-col items-end gap-1">
        <button onClick={() => setOpen(true)} className="rounded-full bg-ink px-3.5 py-1.5 text-[13px] font-medium text-ground">Connect LinkedIn</button>
        {view?.state === "failed" && <span className="max-w-[260px] text-right text-[12px] text-warn">{view.error}</span>}
      </span>
    );
  return (
    <div className="w-[300px] max-w-full text-left" data-login="linkedin">
      <ol className="list-decimal space-y-1 pl-4 text-[13px] text-muted">
        <li>Open linkedin.com in Chrome, signed in.</li>
        <li>Open the developer tools (F12 or ⌥⌘I), tab Network, and reload the page.</li>
        <li>Right-click any request to www.linkedin.com → Copy → Copy as cURL, and paste it here.</li>
      </ol>
      <textarea value={curl} onChange={(e) => setCurl(e.target.value)} rows={4} placeholder="curl 'https://www.linkedin.com/…" className="mt-2 w-full resize-none rounded-lg border border-line bg-sunk px-2.5 py-2 font-mono text-[11px] outline-none" />
      {view?.state === "failed" && <p className="mt-1 text-[12px] text-warn">{view.error}</p>}
      <div className="mt-2 flex items-center gap-3">
        <button disabled={busy || !curl.trim()} onClick={() => void run("start", { curl })} className="rounded-full bg-ink px-3.5 py-1.5 text-[13px] font-medium text-ground disabled:opacity-50">{busy ? "Connecting…" : "Connect"}</button>
        <button onClick={() => setOpen(false)} className="text-[12px] text-faint hover:text-ink">Cancel</button>
      </div>
      <p className="mt-2 text-[11px] text-faint">This hands your LinkedIn sign-in to your own Imprint inbox. LinkedIn's terms don't allow outside apps; your account carries that risk.</p>
    </div>
  );
}

export const chatName = (ch: Ch) => NAME[ch];

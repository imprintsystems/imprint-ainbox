// Gmail Send with Undo: the backend holds each send 5 s (sendAt); this bar shows the countdown from
// sendAt, Undo, then "Sent" or the error. While a send is pending, leaving the page asks first: closing
// does not stop the send, so the browser's own "Leave site?" box is the warning.
import { useEffect, useState } from "react";
import type { Snapshot } from "@/engine/view";

type Send = Snapshot["gmailSends"][number];

const SHOW_SENT_MS = 4_000;

export function SendBar({ sends, onChanged }: { sends: Send[]; onChanged: () => void }) {
  const [t, setT] = useState(Date.now());
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [undoing, setUndoing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const live = sends.filter((s) => s.state === "pending" || s.state === "sending");

  useEffect(() => {
    const i = setInterval(() => setT(Date.now()), 250);
    return () => clearInterval(i);
  }, []);

  useEffect(() => {
    if (!live.length) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [live.length]);

  const shown = sends.filter((s) => !dismissed.includes(s.id) && (s.state === "pending" || s.state === "sending" || s.state === "failed" || (s.state === "sent" && t - (s.sentAt ?? 0) < SHOW_SENT_MS)));
  if (!shown.length) return null;

  const undo = async (s: Send) => {
    setUndoing(s.id);
    setError(null);
    const res = await fetch("/api/gmail/undo", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sendId: s.id }) }).catch(() => null);
    const body = (await res?.json().catch(() => ({}))) as { error?: string } | undefined;
    if (!res?.ok) setError(body?.error ?? "Couldn't undo");
    setUndoing(null);
    onChanged();
  };

  return (
    <div className="fixed inset-x-0 bottom-24 z-50 flex flex-col items-center gap-2 px-3 md:bottom-8" style={{ paddingBottom: "env(safe-area-inset-bottom)" }} aria-live="polite">
      {shown.map((s) => {
        const left = Math.max(0, Math.ceil((s.sendAt - t) / 1000));
        const pending = s.state === "pending" && left > 0;
        return (
          <div key={s.id} data-send={s.state} className={`rise flex w-full max-w-[440px] items-center gap-3 rounded-2xl px-4 py-2.5 text-[14px] shadow-lg ${s.state === "failed" ? "bg-warn text-ground" : "bg-ink text-ground"}`}>
            <span className="min-w-0 flex-1">
              {s.state === "failed" ? (
                <span className="block">{s.error}</span>
              ) : s.state === "sent" ? (
                <span className="block truncate">Sent to {s.personName} from {s.account}</span>
              ) : pending ? (
                <span className="block truncate">
                  Sending to {s.personName} in <span className="tabular">{left}</span>…
                </span>
              ) : (
                <span className="block truncate">Sending to {s.personName}…</span>
              )}
              {error && pending && <span className="block text-[12px] opacity-80">{error}</span>}
            </span>
            {pending && (
              <button onClick={() => void undo(s)} disabled={undoing === s.id} className="shrink-0 rounded-full bg-ground/15 px-4 py-2 font-medium disabled:opacity-50">
                {undoing === s.id ? "Undoing…" : "Undo"}
              </button>
            )}
            {(s.state === "failed" || s.state === "sent") && (
              <button onClick={() => setDismissed((d) => [...d, s.id])} className="shrink-0 rounded-full px-3 py-2 text-[13px] opacity-80 hover:opacity-100">
                OK
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

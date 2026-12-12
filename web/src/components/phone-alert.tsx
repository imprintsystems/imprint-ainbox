// Someone typed a wrong pairing code on a phone: a warning over every screen of the desktop app's
// inbox, and a system notification when a new one arrives. This is the warning a dishonest relay
// can't hold back (the mail goes through it). Dismissed with "OK"; not shown on the phone itself.
import { useEffect, useRef, useState } from "react";
import type { Snapshot } from "@/engine/view";

type Alert = Snapshot["phoneAlerts"][number];

export function PhoneAlert({ alerts, onChanged }: { alerts: Alert[]; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const newest = alerts[0]?.at ?? 0;
  const told = useRef(0);

  useEffect(() => {
    if (!newest || newest <= told.current) return;
    const first = told.current === 0;
    told.current = newest;
    // Only for a wrong code that arrives while the app is open, not for old ones at start.
    if (first && Date.now() - newest > 60_000) return;
    if (typeof Notification === "undefined") return;
    const show = () => new Notification("Imprint: wrong pairing code", { body: `${alerts[0].label} typed a wrong code to reach your inbox.` });
    if (Notification.permission === "granted") show();
    else if (Notification.permission !== "denied") void Notification.requestPermission().then((p) => p === "granted" && show());
  }, [newest, alerts]);

  if (!alerts.length) return null;
  const last = alerts[0];
  const dismiss = async () => {
    setBusy(true);
    await fetch("/api/remote/seen", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).catch(() => null);
    setBusy(false);
    onChanged();
  };
  return (
    <div className="fixed inset-x-0 top-3 z-50 flex justify-center px-3" role="alert" data-phone-alert>
      <div className="flex w-full max-w-[520px] items-start gap-3 rounded-2xl bg-warn px-4 py-3 text-[14px] text-ground shadow-lg">
        <span className="min-w-0 flex-1">
          <span className="block font-medium">
            {alerts.length === 1 ? "A wrong pairing code was typed" : `${alerts.length} wrong pairing codes were typed`}
          </span>
          <span className="block text-[13px] opacity-90">
            Last: {last.label}, {new Date(last.at).toLocaleString()}. If it wasn't you, change your code in Settings → Account → Your phone.
          </span>
        </span>
        <button onClick={() => void dismiss()} disabled={busy} className="shrink-0 rounded-full bg-ground/15 px-3 py-1.5 font-medium disabled:opacity-50">
          OK
        </button>
      </div>
    </div>
  );
}

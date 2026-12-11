// Memory → Connected → Gmail: every connected account with its import progress, plus "Add another".
// Rows wrap on a phone; buttons keep a thumb-sized target.
import { useState } from "react";
import type { Snapshot } from "@/engine/view";
import { AppIcon } from "./icons";
import { GmailConnect } from "./onboarding";

type Gmail = Snapshot["gmail"];

const PUBLIC_MAIL = /^(gmail|googlemail|outlook|hotmail|live|yahoo|icloud|me|proton|protonmail)\./i;

/** Short name of one of the owner's accounts: "lund.example" for erik@lund.example, "erik.lund" for erik.lund@gmail.com. */
export function accountLabel(email: string): string {
  const [local, domain = ""] = email.split("@");
  return PUBLIC_MAIL.test(domain) ? local : domain;
}

/** Small chip naming the account a Gmail person writes to; shown only when several accounts are connected. */
export function AccountChip({ email }: { email: string }) {
  return (
    <span className="max-w-[40%] shrink truncate rounded-full bg-sunk px-1.5 py-px text-[11px] text-muted" title={`Writes to ${email}`} data-account={email}>
      {accountLabel(email)}
    </span>
  );
}
type Account = Gmail["accounts"][number];

function importLine(a: Account): string {
  if (a.import.done) return `${a.import.imported.toLocaleString()} messages imported`;
  const total = a.import.total ? ` of ~${a.import.total.toLocaleString()}` : "";
  return `Importing your mail: ${a.import.imported.toLocaleString()}${total}`;
}

function labelsLine(l: Extract<Account["labels"], { on: true }>, canLabel: boolean): string {
  if (l.error) return `Labels: ${l.error}`;
  if (!l.trainedAt) return "Labels: learning once your mail is imported";
  if (!l.labels) return "Labels: none of your own in Gmail yet, so nothing is labelled";
  const where = canLabel ? "here and in Gmail" : "here only";
  const waiting = canLabel && l.writes?.pending ? ` · ${l.writes.pending} going to Gmail` : "";
  return `Labels: ${l.learned} of your ${l.labels} labels learned · new mail is labelled ${where}${waiting}`;
}

function AccountRow({ a }: { a: Account }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const pct = a.import.total ? Math.min(100, Math.round((a.import.imported / a.import.total) * 100)) : null;
  const disconnect = async () => {
    setBusy(true);
    await fetch("/api/gmail/disconnect", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: a.email }) }).catch(() => undefined);
    setBusy(false);
    setConfirm(false);
  };
  return (
    <div className="mt-2.5 rounded-xl bg-sunk/60 px-3 py-2.5" data-gmail-account={a.email}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <div className="min-w-0 flex-1 truncate text-[13px] text-ink">{a.email}</div>
        {a.expired ? (
          <a href={`/api/gmail/connect?hint=${encodeURIComponent(a.email)}`} className="rounded-full bg-ink px-3 py-1.5 text-[12px] font-medium text-ground">
            Connect again
          </a>
        ) : confirm ? (
          <span className="flex items-center gap-2 text-[12px]">
            <span className="text-muted">Remove this account and its mail from Imprint?</span>
            <button onClick={disconnect} disabled={busy} className="rounded-full bg-ink px-3 py-1.5 text-ground disabled:opacity-40">
              {busy ? "Removing…" : "Remove"}
            </button>
            <button onClick={() => setConfirm(false)} className="px-2 py-1.5 text-faint hover:text-ink">
              Keep
            </button>
          </span>
        ) : (
          <>
            <button onClick={() => setConfirm(true)} className="px-1 py-1.5 text-[12px] text-faint hover:text-ink">
              Disconnect
            </button>
            <span className="text-[12px] text-good">On</span>
          </>
        )}
      </div>
      {!a.expired && <div className="mt-1 text-[12px] text-muted">{importLine(a)}</div>}
      {!a.expired && a.labels?.on && <div className="mt-0.5 text-[12px] text-muted" data-labels-status>{labelsLine(a.labels, a.canLabel)}</div>}
      {!a.expired && !a.canLabel && (
        <div className="mt-1 text-[12px] text-muted" data-allow-labels>
          Labels stay in Imprint for this account.{" "}
          <a href={`/api/gmail/connect?hint=${encodeURIComponent(a.email)}`} className="text-ink underline">
            Allow labels in Gmail
          </a>{" "}
          (Google asks once more; tick every box).
        </div>
      )}
      {!a.expired && !a.import.done && pct !== null && (
        <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-sunk" aria-label={`${pct}% imported`}>
          <div className="h-full rounded-full bg-ink/60" style={{ width: `${pct}%` }} />
        </div>
      )}
      {a.error && <p className="mt-1.5 text-[12px] text-warn">{a.error}</p>}
    </div>
  );
}

export function GmailAccounts({ gmail }: { gmail: Gmail }) {
  const [checking, setChecking] = useState(false);
  const check = async () => {
    setChecking(true);
    await fetch("/api/gmail/refresh", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).catch(() => undefined);
    setChecking(false);
  };
  const accounts = gmail.accounts ?? [];
  return (
    <div className="px-4 py-3" data-row="gmail">
      <div className="flex items-center gap-3">
        <AppIcon app="gmail" size={18} />
        <div className="min-w-0 flex-1">
          <div>Gmail</div>
          <div className="text-[12px] text-muted">
            {accounts.length ? "Checked every few seconds · replies wait in the Drafts of the account the mail came to" : "Reads your mail and keeps replies in your Gmail Drafts"}
          </div>
        </div>
        {accounts.length > 0 && (
          <button onClick={check} disabled={checking} className="shrink-0 rounded-full bg-sunk px-3 py-1.5 text-[12px] text-muted hover:text-ink disabled:opacity-40">
            {checking ? "Checking…" : "Check now"}
          </button>
        )}
      </div>
      <div className="pl-[30px]">
        {accounts.map((a) => (
          <AccountRow key={a.email} a={a} />
        ))}
        {accounts.length > 0 && gmail.configured ? (
          <a href="/api/gmail/connect" className="mt-2.5 inline-block rounded-full bg-sunk px-3.5 py-1.5 text-[13px] text-ink hover:bg-sunk/80">
            Add another Gmail account
          </a>
        ) : (
          <GmailConnect gmail={gmail} className="mt-2.5" />
        )}
      </div>
    </div>
  );
}

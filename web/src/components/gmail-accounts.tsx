// Memory → Connected → Email: every connected mailbox with its import progress, plus "Add another".
// Rows wrap on a phone; buttons keep a thumb-sized target.
import { useState } from "react";
import type { Snapshot } from "@/engine/view";
import { AppIcon } from "./icons";
import { AddMailAccount, MailConnect } from "./mail-connect";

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

function labelsLine(l: Extract<Account["labels"], { on: true }>): string {
  if (l.error) return `Labels: ${l.error}`;
  if (!l.trainedAt) return "Labels: learning once your mail is imported";
  if (!l.labels) return "Labels: none of your own in Gmail yet, so nothing is labelled";
  const waiting = l.writes?.pending ? ` · ${l.writes.pending} going to Gmail` : "";
  return `Labels: ${l.learned} of your ${l.labels} labels learned · new mail is labelled here and in Gmail${waiting}`;
}

function AccountRow({ a, gmail }: { a: Account; gmail: Gmail }) {
  const [confirm, setConfirm] = useState(false);
  const [again, setAgain] = useState(false);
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
        <div className="min-w-0 flex-1 truncate text-[13px] text-ink">
          {a.email}
          <span className="ml-1.5 text-[11px] text-faint">{a.server}</span>
        </div>
        {a.expired ? (
          a.auth === "google" ? (
            <a href={`/api/gmail/google?hint=${encodeURIComponent(a.email)}`} className="rounded-full bg-ink px-3 py-1.5 text-[12px] font-medium text-ground">
              Sign in again
            </a>
          ) : (
            !again && (
              <button onClick={() => setAgain(true)} className="rounded-full bg-ink px-3 py-1.5 text-[12px] font-medium text-ground" data-connect-again>
                Enter the password again
              </button>
            )
          )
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
      {again && <MailConnect gmail={gmail} email={a.email} onDone={() => setAgain(false)} onCancel={() => setAgain(false)} />}
      {!a.expired && <div className="mt-1 text-[12px] text-muted">{importLine(a)}</div>}
      {!a.expired && a.canLabel && a.labels?.on && <div className="mt-0.5 text-[12px] text-muted" data-labels-status>{labelsLine(a.labels)}</div>}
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
          <div>Email</div>
          <div className="text-[12px] text-muted">
            {accounts.length ? "New mail arrives as it comes · replies wait in the Drafts of the account the mail came to" : "Gmail or any mailbox: reads your mail and keeps replies in your Drafts"}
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
          <AccountRow key={a.email} a={a} gmail={gmail} />
        ))}
        <AddMailAccount gmail={gmail} label={accounts.length ? "Add another mail account" : "Add a mail account"} className="mt-2.5" />
      </div>
    </div>
  );
}

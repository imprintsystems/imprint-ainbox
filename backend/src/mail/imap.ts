// Opening an IMAP connection to one mailbox: TLS always (port 993 or STARTTLS, never plain text),
// the account's password or its Google sign-in (XOAUTH2).
import { ImapFlow } from "imapflow";
import type { MailAccount, ServerRow } from "@/db/gmail-db";

/** The server refused the login: the owner has to enter the password again (or sign in again). */
export class LoginRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LoginRefused";
  }
}

/** For tests against a local server with a self-signed certificate. Never set in a real inbox. */
const insecureTls = () => process.env.IMPRINT_MAIL_INSECURE_TLS === "true";

export interface Credentials {
  username: string;
  password?: string;
  accessToken?: string;
}

function traceLogger(id: string) {
  const out = (o: Record<string, unknown>) => {
    const line = (o.msg as string | undefined) ?? "";
    const data = typeof o.data === "string" ? o.data.replace(/\r?\n$/, "") : "";
    console.log(`[imap ${id}] ${new Date().toISOString().slice(11, 23)} ${o.src ?? ""} ${data || line}`.slice(0, 300));
  };
  return { debug: out, info: out, warn: out, error: out };
}

export function imapClient(server: ServerRow, cred: Credentials, id = "imap"): ImapFlow {
  return new ImapFlow({
    host: server.host,
    port: server.port,
    secure: server.tls === "ssl",
    doSTARTTLS: server.tls === "starttls" ? true : undefined,
    tls: insecureTls() ? { rejectUnauthorized: false } : undefined,
    auth: cred.accessToken ? { user: cred.username, accessToken: cred.accessToken } : { user: cred.username, pass: cred.password ?? "" },
    // IMPRINT_MAIL_DEBUG=true: every IMAP command and answer in the log (passwords are not logged).
    logger: process.env.IMPRINT_MAIL_DEBUG === "true" ? traceLogger(id) : false,
    clientInfo: { name: "Imprint inbox" },
    // CONDSTORE is enabled by default when offered; QRESYNC tells us which UIDs vanished.
    qresync: true,
    maxIdleTime: 5 * 60_000,
    // Start listening for new mail (IDLE) 2 s after the last command, not imapflow's default 15 s.
    autoIdleDelay: 2000,
    id,
  });
}

/** Turn imapflow's errors into one the owner can act on. */
export function explainImapError(e: unknown, host: string, gmail: boolean): Error {
  const err = e as { authenticationFailed?: boolean; code?: string; message?: string; responseText?: string; serverResponseCode?: string };
  if (err.authenticationFailed || /AUTHENTICATIONFAILED|Invalid credentials|LOGIN failed|Authentication failed/i.test(`${err.responseText ?? ""} ${err.message ?? ""}`))
    return new LoginRefused(
      gmail
        ? "Gmail refused the password. Gmail needs an app password (myaccount.google.com/apppasswords, with 2-Step Verification on), not your normal password."
        : `${host} refused the login. Check the address and password.`,
    );
  if (err.code === "ENOTFOUND" || err.code === "EAI_AGAIN") return new Error(`Couldn't find the server ${host}`);
  if (err.code === "ECONNREFUSED" || err.code === "ETIMEDOUT" || err.code === "ECONNRESET") return new Error(`Couldn't reach ${host} (${err.code})`);
  if (/certificate|self.signed|CERT_/i.test(`${err.code ?? ""} ${err.message ?? ""}`)) return new Error(`${host} has a certificate that can't be trusted`);
  return new Error(`${host}: ${err.responseText || err.message || String(e)}`);
}

/** Connected and logged in, or a clear error (LoginRefused when it's the password). */
export async function connect(server: ServerRow, cred: Credentials, gmail: boolean, id?: string): Promise<ImapFlow> {
  const c = imapClient(server, cred, id);
  // imapflow emits 'error' on the instance for socket problems after connect; without a listener Node throws.
  c.on("error", () => undefined);
  try {
    await c.connect();
    return c;
  } catch (e) {
    c.close();
    throw explainImapError(e, server.host, gmail);
  }
}

export type CredentialsFor = (a: MailAccount) => Promise<Credentials>;

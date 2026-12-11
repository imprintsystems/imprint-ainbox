// SMTP: checking a login when a mailbox is connected, and (engine/sending.ts) sending after the
// Undo window. TLS always: port 465, or STARTTLS required on 587.
import nodemailer from "nodemailer";
import type { ServerRow } from "@/db/gmail-db";
import { LoginRefused, type Credentials } from "./imap";

const insecureTls = () => process.env.IMPRINT_MAIL_INSECURE_TLS === "true";

export function smtpTransport(server: ServerRow, cred: Credentials) {
  return nodemailer.createTransport({
    host: server.host,
    port: server.port,
    secure: server.tls === "ssl",
    requireTLS: server.tls === "starttls",
    auth: cred.accessToken ? { type: "OAuth2", user: cred.username, accessToken: cred.accessToken } : { user: cred.username, pass: cred.password ?? "" },
    tls: insecureTls() ? { rejectUnauthorized: false } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 60_000,
  });
}

export function explainSmtpError(e: unknown, host: string, gmail: boolean): Error {
  const err = e as { code?: string; responseCode?: number; message?: string };
  if (err.code === "EAUTH" || err.responseCode === 535)
    return new LoginRefused(gmail ? "Gmail refused the password for sending. Use an app password (myaccount.google.com/apppasswords)." : `${host} refused the login for sending. Check the password, or the outgoing server.`);
  if (err.code === "EDNS" || /ENOTFOUND/.test(err.message ?? "")) return new Error(`Couldn't find the outgoing server ${host}`);
  if (err.code === "ESOCKET" || err.code === "ECONNECTION" || err.code === "ETIMEDOUT") return new Error(`Couldn't reach the outgoing server ${host} (${err.message ?? err.code})`);
  return new Error(`Outgoing server ${host}: ${err.message ?? String(e)}`);
}

export async function verifySmtp(server: ServerRow, cred: Credentials, gmail: boolean) {
  const t = smtpTransport(server, cred);
  try {
    await t.verify();
  } catch (e) {
    throw explainSmtpError(e, server.host, gmail);
  } finally {
    t.close();
  }
}

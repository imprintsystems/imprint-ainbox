// Finding a mailbox's server settings from its address, the way Thunderbird does:
//   1. the provider's own file: https://autoconfig.<domain>/mail/config-v1.1.xml, then
//      https://<domain>/.well-known/autoconfig/mail/config-v1.1.xml
//   2. Mozilla's ISPDB (https://autoconfig.thunderbird.net/v1.1/<domain>): only the domain is sent
//   3. the domain's MX record: mail hosted by Google gets Gmail's settings; otherwise the ISPDB entry
//      of the MX host's domain (e.g. mx1.ovh.net -> ovh.net)
//   4. a guess: imap.<domain> on 993 and smtp.<domain> on 465, then 587
// The caller tries the settings with a real login before saving them (mail/connect.ts).
import { resolveMx } from "node:dns/promises";

export type Tls = "ssl" | "starttls";

export interface ServerSettings {
  host: string;
  port: number;
  tls: Tls;
}

export interface MailSettings {
  imap: ServerSettings;
  smtp: ServerSettings;
  /** The login name: usually the address, sometimes only its local part. */
  username: string;
  /** Where the settings came from, shown to the owner. */
  source: "known" | "provider" | "ispdb" | "mx" | "guess" | "manual";
  /** Gmail: labels, threads and categories work over IMAP; a normal password is refused (app password or Google sign-in). */
  provider: "gmail" | "imap";
}

const GMAIL: Omit<MailSettings, "username" | "source"> = {
  imap: { host: "imap.gmail.com", port: 993, tls: "ssl" },
  smtp: { host: "smtp.gmail.com", port: 465, tls: "ssl" },
  provider: "gmail",
};

/** Google's MX hosts: Gmail and Google Workspace domains. */
const GOOGLE_MX = /(^|\.)(google\.com|googlemail\.com)\.?$/i;

export const isGmailHost = (host: string) => /(^|\.)(gmail|googlemail)\.com$/i.test(host);

export function domainOf(email: string): string {
  const at = email.lastIndexOf("@");
  if (at < 1 || at === email.length - 1) throw new Error("That doesn't look like an email address");
  return email.slice(at + 1).toLowerCase().trim();
}

/** The settings in a Thunderbird autoconfig file (config-v1.1.xml), or null when it has no IMAP + SMTP pair. */
export function parseAutoconfig(xml: string, email: string): Omit<MailSettings, "source"> | null {
  const block = (tag: string, type: string) => {
    const re = new RegExp(`<${tag}\\s+type="${type}"[^>]*>([\\s\\S]*?)</${tag}>`, "gi");
    return [...xml.matchAll(re)].map((m) => m[1]);
  };
  const field = (b: string, name: string) => b.match(new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`, "i"))?.[1];
  const server = (b: string): (ServerSettings & { username?: string }) | null => {
    const host = field(b, "hostname");
    const port = Number(field(b, "port"));
    const socket = (field(b, "socketType") ?? "").toUpperCase();
    const tls: Tls | null = socket === "SSL" ? "ssl" : socket === "STARTTLS" ? "starttls" : null;
    // Plain-text connections are never used: a password would cross the network readable.
    if (!host || !port || !tls) return null;
    return { host: fill(host, email), port, tls, username: field(b, "username") };
  };
  // A provider may list several; the first with TLS wins (they are in order of preference).
  const imap = block("incomingServer", "imap").map(server).find(Boolean);
  const smtp = block("outgoingServer", "smtp").map(server).find(Boolean);
  if (!imap || !smtp) return null;
  const { username: user, ...imapServer } = imap;
  const { username: _u, ...smtpServer } = smtp;
  return { imap: imapServer, smtp: smtpServer, username: fill(user ?? "%EMAILADDRESS%", email), provider: isGmailHost(imapServer.host) ? "gmail" : "imap" };
}

function fill(template: string, email: string): string {
  const [local, domain] = [email.slice(0, email.lastIndexOf("@")), domainOf(email)];
  return template.replace(/%EMAILADDRESS%/g, email).replace(/%EMAILLOCALPART%/g, local).replace(/%EMAILDOMAIN%/g, domain);
}

export interface Lookup {
  fetchText(url: string): Promise<string | null>;
  mx(domain: string): Promise<string[]>;
}

const realLookup: Lookup = {
  async fetchText(url) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(6000), redirect: "follow" });
      return res.ok ? await res.text() : null;
    } catch {
      return null;
    }
  },
  async mx(domain) {
    try {
      return (await resolveMx(domain)).sort((a, b) => a.priority - b.priority).map((r) => r.exchange.toLowerCase());
    } catch {
      return [];
    }
  },
};

/** The registrable part of a host, roughly: mx1.mail.ovh.net -> ovh.net (good enough for ISPDB lookups). */
function baseDomain(host: string): string {
  const parts = host.replace(/\.$/, "").split(".");
  return parts.slice(-2).join(".");
}

const ISPDB = (domain: string) => `https://autoconfig.thunderbird.net/v1.1/${encodeURIComponent(domain)}`;

/** Every candidate, best first. The last ones are guesses that the login test confirms or rules out. */
export async function findSettings(email: string, lookup: Lookup = realLookup): Promise<MailSettings[]> {
  const address = email.trim().toLowerCase();
  const domain = domainOf(address);
  if (domain === "gmail.com" || domain === "googlemail.com") return [{ ...GMAIL, username: address, source: "known" }];
  const from = async (url: string, source: MailSettings["source"]): Promise<MailSettings | null> => {
    const xml = await lookup.fetchText(url);
    const s = xml ? parseAutoconfig(xml, address) : null;
    return s ? { ...s, source } : null;
  };
  const provider =
    (await from(`https://autoconfig.${domain}/mail/config-v1.1.xml?emailaddress=${encodeURIComponent(address)}`, "provider")) ??
    (await from(`https://${domain}/.well-known/autoconfig/mail/config-v1.1.xml?emailaddress=${encodeURIComponent(address)}`, "provider"));
  if (provider) return [provider];
  const ispdb = await from(ISPDB(domain), "ispdb");
  if (ispdb) return [ispdb];
  const mx = await lookup.mx(domain);
  if (mx.some((h) => GOOGLE_MX.test(h))) return [{ ...GMAIL, username: address, source: "mx" }];
  const mxBase = mx[0] ? baseDomain(mx[0]) : null;
  if (mxBase && mxBase !== domain) {
    const viaMx = await from(ISPDB(mxBase), "mx");
    if (viaMx) return [viaMx];
  }
  const guess = (smtpPort: number, tls: Tls): MailSettings => ({ imap: { host: `imap.${domain}`, port: 993, tls: "ssl" }, smtp: { host: `smtp.${domain}`, port: smtpPort, tls }, username: address, source: "guess", provider: "imap" });
  return [guess(465, "ssl"), guess(587, "starttls")];
}

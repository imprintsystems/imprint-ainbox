import { describe, expect, it } from "vitest";
import { findSettings, parseAutoconfig, type Lookup } from "./autoconfig";

const xml = (imap: string, smtp: string, user = "%EMAILADDRESS%") => `<?xml version="1.0"?>
<clientConfig version="1.1"><emailProvider id="x">
  ${imap}
  <incomingServer type="pop3"><hostname>pop.x.ch</hostname><port>995</port><socketType>SSL</socketType></incomingServer>
  ${smtp}
</emailProvider></clientConfig>`;
const imap = (host: string, port: number, socket: string, user = "%EMAILADDRESS%") => `<incomingServer type="imap"><hostname>${host}</hostname><port>${port}</port><socketType>${socket}</socketType><username>${user}</username><authentication>password-cleartext</authentication></incomingServer>`;
const smtp = (host: string, port: number, socket: string) => `<outgoingServer type="smtp"><hostname>${host}</hostname><port>${port}</port><socketType>${socket}</socketType><username>%EMAILADDRESS%</username></outgoingServer>`;

describe("a Thunderbird autoconfig file", () => {
  it("gives IMAP and SMTP with TLS and the login name", () => {
    const s = parseAutoconfig(xml(imap("imap.x.ch", 993, "SSL", "%EMAILLOCALPART%"), smtp("smtp.x.ch", 587, "STARTTLS")), "ana@x.ch");
    expect(s).toEqual({ imap: { host: "imap.x.ch", port: 993, tls: "ssl" }, smtp: { host: "smtp.x.ch", port: 587, tls: "starttls" }, username: "ana", provider: "imap" });
  });

  it("never picks a plain-text server, takes the next one with TLS", () => {
    const s = parseAutoconfig(xml(imap("imap.x.ch", 143, "plain") + imap("imap.x.ch", 993, "SSL"), smtp("smtp.x.ch", 25, "plain") + smtp("smtp.x.ch", 465, "SSL")), "ana@x.ch");
    expect(s?.imap.port).toBe(993);
    expect(s?.smtp.port).toBe(465);
    expect(parseAutoconfig(xml(imap("imap.x.ch", 143, "plain"), smtp("smtp.x.ch", 465, "SSL")), "ana@x.ch")).toBeNull();
  });

  it("fills %EMAILDOMAIN% in host names", () => {
    expect(parseAutoconfig(xml(imap("mail.%EMAILDOMAIN%", 993, "SSL"), smtp("mail.%EMAILDOMAIN%", 465, "SSL")), "ana@x.ch")?.imap.host).toBe("mail.x.ch");
  });
});

function fake(files: Record<string, string>, mx: Record<string, string[]> = {}): Lookup & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    async fetchText(url) {
      asked.push(url.split("?")[0]);
      return files[url.split("?")[0]] ?? null;
    },
    async mx(domain) {
      return mx[domain] ?? [];
    },
  };
}

const OK = xml(imap("imap.p.example", 993, "SSL"), smtp("smtp.p.example", 465, "SSL"));

describe("finding the settings, Thunderbird's order", () => {
  it("Gmail addresses need no lookup", async () => {
    const l = fake({});
    expect(await findSettings("Ana@Gmail.com", l)).toEqual([{ imap: { host: "imap.gmail.com", port: 993, tls: "ssl" }, smtp: { host: "smtp.gmail.com", port: 465, tls: "ssl" }, provider: "gmail", username: "ana@gmail.com", source: "known" }]);
    expect(l.asked).toEqual([]);
  });

  it("1. the provider's own file", async () => {
    const l = fake({ "https://autoconfig.p.example/mail/config-v1.1.xml": OK });
    expect((await findSettings("ana@p.example", l))[0]).toMatchObject({ source: "provider", imap: { host: "imap.p.example" } });
  });

  it("2. Mozilla's ISPDB, asked only with the domain", async () => {
    const l = fake({ "https://autoconfig.thunderbird.net/v1.1/p.example": OK });
    expect((await findSettings("ana@p.example", l))[0].source).toBe("ispdb");
    expect(l.asked.every((u) => !u.includes("ana"))).toBe(true);
  });

  it("3. the MX record: Google-hosted mail is Gmail; otherwise the MX host's ISPDB entry", async () => {
    expect((await findSettings("ana@startup.example", fake({}, { "startup.example": ["aspmx.l.google.com"] })))[0]).toMatchObject({ provider: "gmail", source: "mx" });
    const viaMx = await findSettings("ana@shop.example", fake({ "https://autoconfig.thunderbird.net/v1.1/hoster.example": OK }, { "shop.example": ["mx1.hoster.example"] }));
    expect(viaMx[0]).toMatchObject({ source: "mx", imap: { host: "imap.p.example" } });
  });

  it("4. guesses imap. and smtp. on the usual ports", async () => {
    const r = await findSettings("ana@quiet.example", fake({}));
    expect(r.map((s) => [s.imap.host, s.smtp.host, s.smtp.port, s.source])).toEqual([
      ["imap.quiet.example", "smtp.quiet.example", 465, "guess"],
      ["imap.quiet.example", "smtp.quiet.example", 587, "guess"],
    ]);
  });

  it("refuses something that isn't an address", async () => {
    await expect(findSettings("not-an-address", fake({}))).rejects.toThrow(/email address/);
  });
});

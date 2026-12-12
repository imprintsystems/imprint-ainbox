// Mail against a real IMAP server (Dovecot in Docker) and an SMTP server on this machine: connect,
// first read, one message in two folders kept once, deep import, new mail arriving by itself (IDLE),
// deletions, drafts in the Drafts folder, and the guarded send with its copy in Sent.
// Skipped when Docker isn't available.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ImapFlow } from "imapflow";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const dockerOk = (() => {
  try {
    execFileSync("docker", ["version", "-f", "{{.Server.Version}}"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const dir = mkdtempSync(join(tmpdir(), "imprint-mail-it-"));
process.env.DATA_DIR = dir;
process.env.IMPRINT_MAIL_INSECURE_TLS = "true";
process.env.IMPRINT_TYPESAFE = "off";
process.env.IMPRINT_DRAFTS = "off";
process.env.DRY_RUN = "false";

const ME = "ana@test.example";
const PASSWORD = "secret-pass";
const container = `imprint-mail-it-${process.pid}`;
let imapPort = 0;
let smtpPort = 0;
let smtp: SMTPServer;
const received: { to: string[]; raw: string }[] = [];
let admin: ImapFlow;

const day = 86_400_000;
const mime = (o: { from: string; to: string; subject: string; id: string; at: number; text: string; extra?: string }) =>
  Buffer.from(`From: ${o.from}\r\nTo: ${o.to}\r\nSubject: ${o.subject}\r\nMessage-ID: ${o.id}\r\nDate: ${new Date(o.at).toUTCString()}\r\n${o.extra ?? ""}MIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n${o.text}\r\n`);
const put = (folder: string, o: Parameters<typeof mime>[0], flags: string[] = []) => admin.append(folder, mime(o), flags, new Date(o.at));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, ok: () => boolean | Promise<boolean>, ms = 15_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await ok()) return;
    await sleep(200);
  }
  throw new Error(`Timed out waiting for: ${what}`);
}

beforeAll(async () => {
  if (!dockerOk) return;
  execFileSync("docker", ["run", "-d", "--rm", "--name", container, "-e", `USER_PASSWORD=${PASSWORD}`, "-p", "127.0.0.1::31993", "dovecot/dovecot:latest"], { stdio: "ignore" });
  imapPort = Number(execFileSync("docker", ["port", container, "31993/tcp"]).toString().trim().split(":").pop());
  smtp = new SMTPServer({
    secure: true,
    authMethods: ["PLAIN", "LOGIN"],
    onAuth: (auth, _s, cb) => (auth.username === ME && auth.password === PASSWORD ? cb(null, { user: ME }) : cb(new Error("Invalid username or password"))),
    onData: (stream, session, cb) => {
      const chunks: Buffer[] = [];
      stream.on("data", (c: Buffer) => chunks.push(c));
      stream.on("end", () => {
        received.push({ to: session.envelope.rcptTo.map((r) => r.address), raw: Buffer.concat(chunks).toString() });
        cb();
      });
    },
  });
  await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
  smtpPort = (smtp.server.address() as AddressInfo).port;
  await until(
    "Dovecot to accept logins",
    async () => {
      // A failed connect can't be retried on the same client: a new one each time.
      const c = new ImapFlow({ host: "127.0.0.1", port: imapPort, secure: true, tls: { rejectUnauthorized: false }, auth: { user: ME, pass: PASSWORD }, logger: false });
      c.on("error", () => undefined);
      const ok = await c.connect().then(() => true).catch(() => false);
      if (ok) admin = c;
      return ok;
    },
    30_000,
  );
}, 60_000);

afterAll(async () => {
  if (!dockerOk) return;
  const { resetMailRuns } = await import("./sync");
  await resetMailRuns();
  await admin?.logout().catch(() => undefined);
  smtp?.close();
  execFileSync("docker", ["rm", "-f", container], { stdio: "ignore" });
  rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!dockerOk)("a mailbox over IMAP and SMTP", { timeout: 40_000 }, () => {
  const settings = () => ({ imap: { host: "127.0.0.1", port: imapPort, tls: "ssl" as const }, smtp: { host: "127.0.0.1", port: smtpPort, tls: "ssl" as const }, username: ME });
  const load = async () => ({ ...(await import("./accounts")), ...(await import("./sync")), ...(await import("./drafts")), gdb: await import("@/db/gmail-db"), st: await import("@/db/store") });

  it("refuses a wrong password and saves nothing", async () => {
    const { connectAccount, gdb, st } = await load();
    await expect(connectAccount(st.goLive(), { email: ME, password: "wrong", settings: settings() })).rejects.toThrow(/refused the login/);
    expect(gdb.listAccounts()).toEqual([]);
  });

  it("connects, reads the last 14 days into conversations, and keeps a message in two folders once", async () => {
    const { connectAccount, syncGmail, gdb, st } = await load();
    const now = Date.now();
    await admin.mailboxCreate("Archive");
    await put("INBOX", { from: "Bob Weber <bob@bob.example>", to: ME, subject: "Pilot", id: "<b1@bob.example>", at: now - 2 * day, text: "Can you send me the pilot plan by Friday? Gr=C3=BCsse" });
    await put("Archive", { from: "Bob Weber <bob@bob.example>", to: ME, subject: "Pilot", id: "<b1@bob.example>", at: now - 2 * day, text: "Can you send me the pilot plan by Friday?" });
    await put("Sent", { from: `Ana <${ME}>`, to: "bob@bob.example", subject: "Re: Pilot", id: "<a1@test.example>", at: now - day, text: "Here it is.", extra: "In-Reply-To: <b1@bob.example>\r\nReferences: <b1@bob.example>\r\n" }, ["\\Seen"]);
    await put("INBOX", { from: "Shop <news@shop.example>", to: ME, subject: "Sale", id: "<n1@shop.example>", at: now - day, text: "50% off", extra: "List-Unsubscribe: <mailto:u@shop.example>\r\n" });
    await put("INBOX", { from: "Carol <carol@carol.example>", to: ME, subject: "Old news", id: "<c1@carol.example>", at: now - 30 * day, text: "From a month ago" });
    await put("Trash", { from: "Eve <eve@eve.example>", to: ME, subject: "Deleted", id: "<e1@eve.example>", at: now - day, text: "In the trash" });

    const store = st.goLive();
    const r = await connectAccount(store, { email: ME, password: PASSWORD, name: "Ana", settings: settings() });
    expect(r.settings.provider).toBe("imap");
    await syncGmail(store, true);
    expect(gdb.getAccount(ME)?.error).toBeUndefined();

    const bob = store.people.find((p) => p.identifiers.emails.includes("bob@bob.example"));
    expect(bob?.displayName).toBe("Bob Weber");
    const sigs = store.signals.filter((s) => s.personId === bob!.id).sort((a, b) => a.occurredAt - b.occurredAt);
    expect(sigs.map((s) => [s.direction, s.rawText])).toEqual([["inbound", "Can you send me the pilot plan by Friday? Grüsse"], ["outbound", "Here it is."]]);
    // Reply on the same thread, from the right account.
    expect(Object.values(store.gmailThreads ?? {})[0]).toMatchObject({ account: ME, messageId: "<a1@test.example>", subject: "Pilot" });
    expect(store.people.some((p) => p.identifiers.emails.includes("carol@carol.example"))).toBe(false);
    expect(store.people.some((p) => p.identifiers.emails.includes("news@shop.example"))).toBe(false);
    expect(store.people.some((p) => p.identifiers.emails.includes("eve@eve.example"))).toBe(false);
    const stored = gdb.messagesInAccountForTests(ME);
    expect(stored.filter((m) => m.messageId === "<b1@bob.example>")).toHaveLength(1);
    expect(stored.find((m) => m.messageId === "<n1@shop.example>")?.bulk).toBe("Mailing list");
  });

  it("imports the older mail in the background, without making it a conversation", async () => {
    const { mailSettled, syncGmail, gdb, st } = await load();
    await until("the import to finish", async () => {
      await syncGmail(st.db(), true);
      await mailSettled();
      return !!gdb.getAccount(ME)?.importDone;
    });
    const stored = gdb.messagesInAccountForTests(ME);
    expect(stored.find((m) => m.messageId === "<c1@carol.example>")?.text).toBe("From a month ago");
    expect(gdb.getAccount(ME)).toMatchObject({ importDone: true, imported: stored.length });
    expect(st.db().people.some((p) => p.identifiers.emails.includes("carol@carol.example"))).toBe(false);
  });

  it("new mail arrives by itself (the server tells the open connection)", async () => {
    const { st } = await load();
    await put("INBOX", { from: "Dave <dave@dave.example>", to: ME, subject: "Hello", id: "<d1@dave.example>", at: Date.now(), text: "Are you free on Thursday?" });
    await until("Dave to show up", () => st.db().people.some((p) => p.identifiers.emails.includes("dave@dave.example")), 20_000);
  });

  it("drops a message deleted on the server", async () => {
    const { syncGmail, gdb, st } = await load();
    const lock = await admin.getMailboxLock("INBOX");
    try {
      const [uid] = (await admin.search({ header: { "message-id": "<c1@carol.example>" } }, { uid: true })) || [];
      await admin.messageDelete(String(uid), { uid: true });
    } finally {
      lock.release();
    }
    await syncGmail(st.db(), true);
    expect(gdb.messagesInAccountForTests(ME).some((m) => m.messageId === "<c1@carol.example>")).toBe(false);
  });

  it("saves the draft in Drafts, replacing Imprint's earlier one", async () => {
    const { saveGmailDraft, st } = await load();
    const store = st.db();
    const first = await saveGmailDraft(store, { to: "bob@bob.example", subject: "Re: Pilot", body: "Thursday works." }, ME);
    const second = await saveGmailDraft(store, { to: "bob@bob.example", subject: "Re: Pilot", body: "Thursday at 10 works." }, ME);
    expect(second.draftId).not.toBe(first.draftId);
    const lock = await admin.getMailboxLock("Drafts");
    try {
      const all = [];
      for await (const m of admin.fetch("1:*", { envelope: true, source: true, flags: true })) all.push(m);
      expect(all).toHaveLength(1);
      expect(all[0].envelope?.messageId).toBe(second.draftId);
      expect(all[0].flags?.has("\\Draft")).toBe(true);
      expect(all[0].source?.toString()).toContain("In-Reply-To: <a1@test.example>");
    } finally {
      lock.release();
    }
  });

  it("sends only a due Send press, over SMTP, with a copy in Sent and the draft gone", async () => {
    const { sendDraft, saveGmailDraft, st } = await load();
    const store = st.db();
    const { draftId } = await saveGmailDraft(store, { to: "bob@bob.example", subject: "Re: Pilot", body: "Sending the plan now." }, ME);
    await expect(sendDraft(store, ME, draftId, "bob@bob.example")).rejects.toThrow(/approval/);
    expect(received).toEqual([]);
    store.gmailSends = [{ id: "s1", personId: "p", artifactId: "a", account: ME, draftId, to: "bob@bob.example", body: "Sending the plan now.", pressedAt: Date.now() - 6000, sendAt: Date.now() - 1000, state: "sending" }];
    await sendDraft(store, ME, draftId, "bob@bob.example");
    expect(received).toHaveLength(1);
    expect(received[0].to).toEqual(["bob@bob.example"]);
    expect(received[0].raw).toContain("Sending the plan now.");
    expect(received[0].raw).toContain(`Message-ID: ${draftId}`);
    // Counted with a fresh look (STATUS on the folder this test connection has open can be stale).
    for (const [folder, n] of [["Drafts", 0], ["Sent", 2]] as const) {
      const lock = await admin.getMailboxLock(folder);
      try {
        await admin.noop();
        const uids = (await admin.search({ all: true }, { uid: true })) || [];
        expect([folder, uids.length]).toEqual([folder, n]);
      } finally {
        lock.release();
      }
    }
  });

  it("starts again where it stopped, without reading anything twice", async () => {
    const { resetMailRuns, syncGmail, gdb, st } = await load();
    const before = gdb.messagesInAccountForTests(ME).length;
    await resetMailRuns();
    await syncGmail(st.db(), true);
    expect(gdb.messagesInAccountForTests(ME).length).toBe(before + 1); // + the sent copy, read from Sent
  });

  it("keeps a message's files, reads one from the mailbox when opened, and finds them for mail stored before", async () => {
    const { syncGmail, mailSettled, resetMailRuns, gdb, st } = await load();
    const { mailFile } = await import("./files");
    const { GET } = await import("@/routes/media/route");
    const pdf = Buffer.from("%PDF-1.4\n" + "x".repeat(3000) + "\n%%EOF");
    const raw = Buffer.from(
      [
        `From: Bob Weber <bob@bob.example>`, `To: ${ME}`, "Subject: The contract", "Message-ID: <f1@bob.example>", `Date: ${new Date().toUTCString()}`, "MIME-Version: 1.0",
        'Content-Type: multipart/mixed; boundary="B"', "", "--B", "Content-Type: text/plain; charset=utf-8", "", "Signed version attached.", "--B",
        'Content-Type: application/pdf; name="Contract.pdf"', 'Content-Disposition: attachment; filename="Contract.pdf"', "Content-Transfer-Encoding: base64", "",
        pdf.toString("base64").replace(/.{76}/g, "$&\r\n"), "--B--", "",
      ].join("\r\n"),
    );
    await admin.append("INBOX", raw, [], new Date());
    await syncGmail(st.db(), true);
    const sig = () => st.db().signals.find((s) => s.rawText === "Signed version attached.");
    expect(sig()?.media).toEqual([{ kind: "file", name: "Contract.pdf", mime: "application/pdf", size: expect.any(Number), src: expect.stringMatching(/^mail:/) }]);

    const src = sig()!.media![0].src!;
    const id = src.split("/")[1];
    const f = await mailFile(ME, decodeURIComponent(id), "2");
    expect(f.bytes.equals(pdf)).toBe(true);
    const res = await GET(new Request(`http://x/api/media?src=${encodeURIComponent(src)}&download=1`));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain("attachment");
    expect(Buffer.from(await res.arrayBuffer()).equals(pdf)).toBe(true);
    const part = await GET(new Request(`http://x/api/media?src=${encodeURIComponent(src)}`, { headers: { range: "bytes=0-7" } }));
    expect(part.status).toBe(206);
    expect(Buffer.from(await part.arrayBuffer()).toString()).toBe("%PDF-1.4");
    expect((await GET(new Request(`http://x/api/media?src=${encodeURIComponent(src.replace(/\/2$/, "/9"))}`))).status).toBe(404);

    // As stored by a version that kept no files: they are found again, and the conversation shows them.
    await mailSettled();
    await resetMailRuns();
    gdb.gmailDb().exec("UPDATE gmail_messages SET attachments = NULL");
    delete sig()!.media;
    await syncGmail(st.db(), true);
    await until("the files of earlier mail to be read", async () => {
      await mailSettled();
      return gdb.unscannedMail(ME, 1).length === 0 && !!sig()?.media;
    });
    expect(sig()?.media?.[0]).toMatchObject({ name: "Contract.pdf" });
    expect(gdb.messagesInAccountForTests(ME).filter((m) => m.attachments === undefined)).toEqual([]);
  });

  it("disconnecting deletes the mailbox's mail and password", async () => {
    const { disconnectAccount, gdb, st } = await load();
    await disconnectAccount(st.db(), ME);
    expect(gdb.listAccounts()).toEqual([]);
    expect(gdb.messagesInAccountForTests(ME)).toEqual([]);
  });
});

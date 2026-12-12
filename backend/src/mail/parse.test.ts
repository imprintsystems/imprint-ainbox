import { describe, expect, it } from "vitest";
import type { StoredMessage } from "@/db/gmail-db";
import { attachmentsOf, bodyText, bulkReason, decodePart, folderLabels, gmailLabels, messageIds, messageKey, parseAddress, parseHeaders, parseMailSrc, pickTextPart, signalsFromThread, threadKeyFor, type BodyNode } from "./parse";

describe("message text", () => {
  it("decodes quoted-printable in its charset, base64, and plain 8bit", () => {
    expect(decodePart(Buffer.from("Gr=C3=BCezi mitenand=\r\n, =C3=A7a va?"), "quoted-printable", "utf-8")).toBe("Grüezi mitenand, ça va?");
    expect(decodePart(Buffer.from("Caf=E9"), "quoted-printable", "iso-8859-1")).toBe("Café");
    expect(decodePart(Buffer.from(Buffer.from("Hallo Welt ✓").toString("base64").replace(/(.{8})/g, "$1\r\n")), "base64", "utf-8")).toBe("Hallo Welt ✓");
    expect(decodePart(Buffer.from("plain"), "7bit", "us-ascii")).toBe("plain");
    expect(decodePart(Buffer.from("x"), "8bit", "no-such-charset")).toBe("x");
  });

  it("reads the plain text part, not attachments; html when there is no plain text", () => {
    const tree = {
      type: "multipart/mixed",
      childNodes: [
        { part: "1", type: "multipart/alternative", childNodes: [{ part: "1.1", type: "text/plain", encoding: "quoted-printable", parameters: { charset: "utf-8" }, size: 120 }, { part: "1.2", type: "text/html", size: 400 }] },
        { part: "2", type: "text/plain", disposition: "attachment", size: 9000 },
      ],
    };
    expect(pickTextPart(tree)).toEqual({ part: "1.1", html: false, encoding: "quoted-printable", charset: "utf-8", size: 120 });
    expect(pickTextPart({ type: "multipart/alternative", childNodes: [{ part: "1", type: "text/html", encoding: "base64", size: 10 }] })).toMatchObject({ part: "1", html: true });
    // A single-part message has no part number: its body is part 1.
    expect(pickTextPart({ type: "text/plain", size: 5 })).toMatchObject({ part: "1" });
    expect(pickTextPart({ type: "image/png" })).toBeNull();
  });

  it("keeps only the new text of a reply, from html too", () => {
    expect(bodyText("Sounds good.\n\nOn Mon, Dec 7, 2026 at 10:00 Ana wrote:\n> earlier", false)).toBe("Sounds good.");
    expect(bodyText("<style>p{}</style><p>Hi <b>Ana</b></p>", true)).toBe("Hi Ana");
  });
});

describe("headers", () => {
  it("unfolds a header block and reads Message-IDs", () => {
    const h = parseHeaders("References: <a@x>\r\n <b@x>\r\nList-Unsubscribe: <mailto:u@x>\r\n\r\n");
    expect(messageIds(h.references)).toEqual(["<a@x>", "<b@x>"]);
    expect(h["list-unsubscribe"]).toBe("<mailto:u@x>");
  });
});

describe("labels", () => {
  it("Gmail: system labels by their usual names, the owner's own as Label_<name>, unread and starred from flags", () => {
    expect(gmailLabels(new Set(["\\Inbox", "\\Important", "Clients/2026", "Receipts"]), new Set(["\\Flagged"]), ["CATEGORY_UPDATES"]).sort()).toEqual(["CATEGORY_UPDATES", "IMPORTANT", "INBOX", "Label_Clients/2026", "Label_Receipts", "STARRED", "UNREAD"]);
    expect(gmailLabels(new Set(["\\Sent"]), new Set(["\\Seen"]))).toEqual(["SENT"]);
  });

  it("other providers: the folder's use and flags, no learned labels", () => {
    expect(folderLabels("\\Sent", ["\\Seen"])).toEqual(["SENT"]);
    expect(folderLabels(undefined, [])).toEqual(["UNREAD"]);
  });
});

describe("bulk mail", () => {
  it.each([
    [["CATEGORY_PROMOTIONS"], {}, "a@x.io", "Promotions"],
    [[], { "list-id": "<news.x>" }, "a@x.io", "Mailing list"],
    [[], { precedence: "bulk" }, "a@x.io", "Bulk mail"],
    [[], { "auto-submitted": "auto-replied" }, "a@x.io", "Sent automatically"],
    [[], {}, "no-reply@shop.com", "No-reply sender"],
    [[], { "auto-submitted": "no" }, "ana@x.io", null],
  ])("%j %j from %s -> %s", (labels, headers, from, want) => {
    expect(bulkReason(labels as string[], headers as Record<string, string>, from as string)).toBe(want);
  });
});

describe("ids and threads", () => {
  it("one id per message across folders: Gmail's own, else from Message-ID, else where it is", () => {
    expect(messageKey({ gmailId: "1789", messageId: "<a@x>", folder: "INBOX", uidValidity: 1, uid: 4 })).toBe("1789");
    const a = messageKey({ messageId: "<A@x>", folder: "INBOX", uidValidity: 1, uid: 4 });
    expect(messageKey({ messageId: "<a@x>", folder: "Archive", uidValidity: 9, uid: 77 })).toBe(a);
    expect(messageKey({ folder: "INBOX", uidValidity: 1, uid: 4 })).not.toBe(messageKey({ folder: "INBOX", uidValidity: 1, uid: 5 }));
  });

  it("a reply joins the thread of a message it names; else the thread is named after the first message", () => {
    const known = (ids: string[]) => (ids.includes("<parent@x>") ? "t-known" : undefined);
    expect(threadKeyFor({ gmailThreadId: "177", refs: [], known })).toBe("177");
    expect(threadKeyFor({ messageId: "<c@x>", refs: ["<root@x>", "<parent@x>"], known })).toBe("t-known");
    const root = threadKeyFor({ messageId: "<root@x>", refs: [], known: () => undefined });
    expect(threadKeyFor({ messageId: "<b@x>", refs: ["<root@x>"], known: () => undefined })).toBe(root);
  });
});

describe("a thread as signals", () => {
  const msg = (over: Partial<StoredMessage>): StoredMessage => ({ account: "me@x.io", id: String(Math.random()), threadId: "t", at: 1, from: "bob@y.io", fromName: "Bob", to: ["me@x.io"], cc: [], subject: "Pilot", labels: ["INBOX"], snippet: "", text: "hi", bulk: null, ...over });

  it("the other person's messages and mine, in order, with what a reply needs", () => {
    const r = signalsFromThread("t", [msg({ at: 2, text: "Can you send the contract?", messageId: "<2@y>", refs: "<1@x>" }), msg({ at: 1, from: "me@x.io", fromName: "Me", to: ["bob@y.io"], labels: ["SENT"], text: "Here is the pilot plan", messageId: "<1@x>" })], ["me@x.io"]);
    if ("skip" in r) throw new Error(r.skip);
    expect(r.counterpart).toBe("bob@y.io");
    expect(r.signals.map((s) => [s.direction, s.text])).toEqual([["outbound", "Here is the pilot plan"], ["inbound", "Can you send the contract?"]]);
    expect(r.ref).toMatchObject({ threadId: "t", messageId: "<2@y>", references: "<1@x> <2@y>", subject: "Pilot" });
  });

  it("skips bulk, mail only between my own addresses, and drafts", () => {
    expect(signalsFromThread("t", [msg({ bulk: "Mailing list" })], "me@x.io")).toEqual({ skip: "Mailing list" });
    expect(signalsFromThread("t", [msg({ from: "me@x.io", to: ["me2@x.io"], labels: ["SENT"] })], ["me@x.io", "me2@x.io"])).toEqual({ skip: "Only you" });
    expect(signalsFromThread("t", [msg({ labels: ["DRAFT"] })], "me@x.io")).toEqual({ skip: "Empty" });
  });
});

describe("attachments", () => {
  const tree: BodyNode = {
    type: "multipart/mixed",
    childNodes: [
      {
        part: "1",
        type: "multipart/related",
        childNodes: [
          { part: "1.1", type: "multipart/alternative", childNodes: [{ part: "1.1.1", type: "text/plain", size: 300 }, { part: "1.1.2", type: "text/html", size: 900 }] },
          { part: "1.2", type: "image/png", size: 4_000, disposition: "inline", dispositionParameters: { filename: "logo.png" } },
          { part: "1.3", type: "image/jpeg", encoding: "base64", size: 400_000, disposition: "inline", parameters: { name: "site.jpg" } },
        ],
      },
      { part: "2", type: "application/pdf", encoding: "base64", size: 120_000, disposition: "attachment", dispositionParameters: { filename: "Offer.pdf" } },
      { part: "3", type: "text/calendar", size: 2_000, parameters: { name: "invite.ics" } },
      { part: "4", type: "message/rfc822", size: 9_000, disposition: "attachment" },
    ],
  };

  it("lists files, big pictures in the body and forwarded mail; not the text, html or small logos", () => {
    expect(attachmentsOf(tree)).toEqual([
      { part: "1.3", name: "site.jpg", mime: "image/jpeg", size: 300_000 },
      { part: "2", name: "Offer.pdf", mime: "application/pdf", size: 90_000 },
      { part: "3", name: "invite.ics", mime: "text/calendar", size: 2_000 },
      { part: "4", mime: "message/rfc822", size: 9_000 },
    ]);
    expect(attachmentsOf({ type: "text/plain", size: 10 })).toEqual([]);
  });

  it("an email with only a file shows it, with an address the page reads it from", () => {
    const r = signalsFromThread("t", [{ account: "me@x.io", id: "m1", threadId: "t", at: 1, from: "bob@y.io", to: ["me@x.io"], cc: [], subject: "Scan", labels: ["INBOX"], snippet: "", text: "", bulk: null, attachments: [{ part: "2", name: "scan.pdf", mime: "application/pdf", size: 1000 }] }], ["me@x.io"]);
    if ("skip" in r) throw new Error(r.skip);
    expect(r.signals[0]).toMatchObject({ text: "📎 scan.pdf", mediaText: true, media: [{ kind: "file", name: "scan.pdf", src: "mail:me%40x.io/m1/2" }] });
    expect(parseMailSrc("mail:me%40x.io/m1/2")).toEqual({ account: "me@x.io", id: "m1", part: "2" });
    expect(parseMailSrc("mail:me%40x.io/m1/../x")).toBeNull();
    expect(parseAddress("Bob <bob@y.io>")?.email).toBe("bob@y.io");
  });
});

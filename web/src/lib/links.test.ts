import { describe, expect, it } from "vitest";
import { splitLinks } from "./links";

const links = (t: string) => splitLinks(t).filter((p) => "href" in p).map((p) => ("href" in p ? [p.text, p.href] : []));

describe("links found by regex", () => {
  it("https, http, www and email addresses", () => {
    expect(links("See https://example.org/a?b=1#c and http://x.io, or www.example.org. Mail ana@x.ch!")).toEqual([
      ["https://example.org/a?b=1#c", "https://example.org/a?b=1#c"],
      ["http://x.io", "http://x.io"],
      ["www.example.org", "https://www.example.org"],
      ["ana@x.ch", "mailto:ana@x.ch"],
    ]);
  });

  it("keeps the text around them, unchanged", () => {
    const t = "Hoi! Agenda: https://cal.example/m/123.\nSee you";
    expect(splitLinks(t).map((p) => p.text).join("")).toBe(t);
  });

  it("drops sentence punctuation but keeps a parenthesis of the link", () => {
    expect(links("(see https://en.wikipedia.org/wiki/A_(b))")).toEqual([["https://en.wikipedia.org/wiki/A_(b)", "https://en.wikipedia.org/wiki/A_(b)"]]);
    expect(links("Link: https://x.ch/path.")).toEqual([["https://x.ch/path", "https://x.ch/path"]]);
    expect(links('"https://x.ch"')).toEqual([["https://x.ch", "https://x.ch"]]);
  });

  it("an address inside a URL is part of the URL", () => {
    expect(links("https://zoom.us/j/1?email=ana@x.ch")).toEqual([["https://zoom.us/j/1?email=ana@x.ch", "https://zoom.us/j/1?email=ana@x.ch"]]);
  });

  it("nothing else: no bare domains, no javascript:, no file names", () => {
    expect(links("report.pdf, e.g. this, example.org, javascript:alert(1), ftp://x.ch")).toEqual([]);
  });
});

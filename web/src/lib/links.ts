// Links in message text, found with a regular expression only: nothing is fetched to look at them
// (no previews, no checks), the browser goes there only when the owner clicks.
//   https://… and http://…   as written
//   www.…                    opened as https://www.…
//   name@domain.tld          opened as mailto:
// Trailing punctuation stays text ("see https://x.ch/a." links https://x.ch/a), and a closing
// parenthesis is kept only when the link opened one ("(https://en.wikipedia.org/wiki/A_(b))").
export type Piece = { text: string } | { text: string; href: string };

const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"'`]+|\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const TRAILING_CHAR = /[.,;:!?'"»”’)\]}>]/;
const count = (s: string, c: string) => s.split(c).length - 1;

/** Drop punctuation that ends the sentence, not the link; keep a ")" that closes a "(" of the link. */
function trim(raw: string): string {
  let s = raw;
  while (s && TRAILING_CHAR.test(s.slice(-1))) {
    if (s.endsWith(")") && count(s, "(") >= count(s, ")")) break;
    s = s.slice(0, -1);
  }
  return s;
}

export function hrefOf(link: string): string | null {
  if (/^https?:\/\//i.test(link)) return link;
  if (/^www\./i.test(link)) return `https://${link}`;
  if (/^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$/.test(link)) return `mailto:${link}`;
  return null;
}

/** The text cut into plain pieces and links. */
export function splitLinks(text: string): Piece[] {
  const out: Piece[] = [];
  let at = 0;
  for (const m of text.matchAll(LINK)) {
    const start = m.index ?? 0;
    // An address right after "://" or inside a URL is part of that URL, already taken.
    if (start < at) continue;
    const link = trim(m[0]);
    const href = hrefOf(link);
    if (!href || link.length < 4) continue;
    if (start > at) out.push({ text: text.slice(at, start) });
    out.push({ text: link, href });
    at = start + link.length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

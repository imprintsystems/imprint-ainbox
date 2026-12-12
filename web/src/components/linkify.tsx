// Message text with its links clickable: blue, underlined, opened in a new window (the desktop app sends
// them to the browser). Found by regex (lib/links.ts): nothing is requested before the click, and the
// site opened learns nothing about where the click came from (noreferrer).
import { splitLinks } from "@/lib/links";

export function Linkify({ text, onDark = true }: { text: string; onDark?: boolean }) {
  return (
    <>
      {splitLinks(text).map((p, i) =>
        "href" in p ? (
          <a
            key={i}
            href={p.href}
            target="_blank"
            rel="noopener noreferrer nofollow"
            referrerPolicy="no-referrer"
            onClick={(e) => e.stopPropagation()}
            className={`break-all underline underline-offset-2 ${onDark ? "text-sky-400 hover:text-sky-300" : "text-blue-800 hover:text-blue-900"}`}
            data-link
          >
            {p.text}
          </a>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}

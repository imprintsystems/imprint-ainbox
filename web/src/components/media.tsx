// Photos, videos, voice messages and files on a message, read through GET /api/media. A photo opens
// full size over the page (Esc or a click closes it); a file downloads, a PDF opens in a new tab.
import { useEffect, useState } from "react";
import type { Attachment } from "@/engine/types";

export const mediaUrl = (a: Attachment, opts: { thumb?: boolean; download?: boolean } = {}) =>
  `/api/media?src=${encodeURIComponent(a.src ?? "")}${opts.thumb ? "&thumb=1" : ""}${opts.download ? "&download=1" : ""}`;

export function fileSize(n: number | undefined) {
  if (!n) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

const FileIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
    <path d="M14 3v5h5" />
  </svg>
);

function Photo({ a, onOpen }: { a: Attachment; onOpen: () => void }) {
  const [failed, setFailed] = useState(false);
  // Room for the picture before it loads, so the conversation doesn't jump.
  const ratio = a.w && a.h ? Math.min(Math.max(a.w / a.h, 0.5), 2.5) : undefined;
  if (failed) return <FileRow a={a} />;
  return (
    <button onClick={onOpen} className={`block w-full overflow-hidden rounded-xl ${a.sticker ? "" : "bg-black/10"}`} style={ratio ? { aspectRatio: String(ratio) } : { minHeight: 80 }} aria-label={`Open ${a.name ?? "photo"}`} data-media={a.sticker ? "sticker" : "image"}>
      <img src={mediaUrl(a, { thumb: true })} alt={a.name ?? ""} loading="lazy" onError={() => setFailed(true)} className={`h-full w-full ${a.sticker ? "object-contain" : "object-cover"}`} />
    </button>
  );
}

function FileRow({ a, mine }: { a: Attachment; mine?: boolean }) {
  const pdf = a.mime === "application/pdf";
  const meta = [fileSize(a.size), a.mime?.split("/")[1]?.toUpperCase().slice(0, 8)].filter(Boolean).join(" · ");
  const inner = (
    <>
      <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${mine ? "bg-black/15" : "bg-ground/70"}`}><FileIcon /></span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] font-medium">{a.name || "File"}</span>
        {(meta || !a.src) && <span className="block truncate text-[12px] opacity-70">{a.src ? meta : `${meta ? `${meta} · ` : ""}open it in Slack`}</span>}
      </span>
    </>
  );
  if (!a.src) return <div className="flex items-center gap-2.5 py-1" data-media="file">{inner}</div>;
  return (
    <a href={mediaUrl(a, { download: !pdf })} target={pdf ? "_blank" : undefined} rel="noreferrer" download={pdf ? undefined : (a.name ?? true)} className="flex items-center gap-2.5 rounded-lg py-1 hover:opacity-80" data-media="file">
      {inner}
    </a>
  );
}

export function MediaList({ media, mine }: { media: Attachment[]; mine?: boolean }) {
  const [open, setOpen] = useState<Attachment | null>(null);
  const photos = media.filter((a) => a.kind === "image" && a.src);
  return (
    <div className="flex flex-col gap-1">
      {photos.length > 0 && (
        <div className={`grid gap-1 ${photos.length > 1 ? "grid-cols-2" : ""}`}>
          {photos.map((a, i) => <Photo key={a.src ?? i} a={a} onOpen={() => setOpen(a)} />)}
        </div>
      )}
      {media.map((a, i) => {
        if (a.kind === "image" && a.src) return null;
        if (a.kind === "video" && a.src) return <video key={i} src={mediaUrl(a)} controls preload="metadata" playsInline className="max-h-[360px] w-full rounded-xl bg-black" data-media="video" />;
        if (a.kind === "audio" && a.src) return <audio key={i} src={mediaUrl(a)} controls preload="none" className="w-full min-w-[240px]" data-media="audio" />;
        return <FileRow key={i} a={a} mine={mine} />;
      })}
      {open && <Viewer a={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function Viewer({ a, onClose }: { a: Attachment; onClose: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-black/90" onClick={onClose} role="dialog" aria-label={a.name ?? "Photo"} data-media-viewer>
      <div className="flex items-center gap-3 px-4 py-3 text-[14px] text-white/85" onClick={(e) => e.stopPropagation()}>
        <span className="min-w-0 flex-1 truncate">{a.name}</span>
        <a href={mediaUrl(a, { download: true })} download={a.name ?? true} className="rounded-full bg-white/15 px-3 py-1 hover:bg-white/25">Download</a>
        <button onClick={onClose} className="rounded-full bg-white/15 px-3 py-1 hover:bg-white/25">Close</button>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center p-4">
        <img src={mediaUrl(a)} alt={a.name ?? ""} className="max-h-full max-w-full object-contain" onClick={(e) => e.stopPropagation()} />
      </div>
    </div>
  );
}

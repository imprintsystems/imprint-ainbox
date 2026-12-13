import { db } from "@/db/store";
import { matrixMedia } from "@/matrix/client";
import { mailFile } from "@/mail/files";
import { parseMailSrc } from "@/mail/parse";
import { isSlackAvatar } from "@/integrations/slack";

// GET /api/media?src=<Attachment.src>[&thumb=1][&download=1]: a photo or file of a message.
// GET /api/media?src=<Person.avatar | Store.avatars value>&avatar=1: someone's photo, small and square.
//   mxc://...   WhatsApp and LinkedIn, from the inbox's Matrix server (only files of messages in the inbox)
//   mail:...    email, read from the mailbox (only files the import listed)
// The page shows pictures, videos and voice messages from here, so these come back inline; anything
// else (and SVG, HTML, which could run in the page) only as a download, sandboxed.

const INLINE = /^(image\/(png|jpe?g|gif|webp|avif|bmp)|video\/(mp4|webm|ogg|quicktime)|audio\/(ogg|mpeg|mp4|mp3|aac|webm|wav|x-m4a|opus)|application\/pdf)$/;

export async function GET(req: Request) {
  const url = new URL(req.url);
  const src = url.searchParams.get("src") ?? "";
  const thumb = url.searchParams.get("thumb") === "1";
  const download = url.searchParams.get("download") === "1";
  try {
    if (url.searchParams.get("avatar") === "1") return await avatar(req, src);
    if (src.startsWith("mxc://")) {
      const known = db().signals.find((s) => s.media?.some((a) => a.src === src));
      if (!known) return Response.json({ error: "File not found" }, { status: 404 });
      const att = known.media!.find((a) => a.src === src)!;
      const res = await matrixMedia(db(), src, thumb && att.kind === "image");
      const bytes = Buffer.from(await res.arrayBuffer());
      return serve(req, bytes, res.headers.get("content-type") || att.mime || "application/octet-stream", att.name, download);
    }
    const mail = parseMailSrc(src);
    if (mail) {
      const f = await mailFile(mail.account, mail.id, mail.part);
      return serve(req, f.bytes, f.mime, f.name, download);
    }
    return Response.json({ error: "Unknown file address" }, { status: 400 });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 404 });
  }
}

/** The bytes with safe headers, and byte ranges (Safari plays a video only when they work). */
export function serve(req: Request, bytes: Buffer, type: string, name: string | undefined, download: boolean): Response {
  const mime = type.split(";")[0].trim().toLowerCase();
  const inline = !download && INLINE.test(mime);
  const headers = new Headers({
    "Content-Type": inline ? mime : "application/octet-stream",
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name || "file")}`,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox; default-src 'none'",
    "Cache-Control": "private, max-age=604800",
    "Accept-Ranges": "bytes",
  });
  const range = req.headers.get("range")?.match(/^bytes=(\d*)-(\d*)$/);
  if (range && (range[1] || range[2])) {
    const size = bytes.length;
    let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    let end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (!range[1]) end = size - 1;
    if (start >= size || start > end) {
      headers.set("Content-Range", `bytes */${size}`);
      return new Response(null, { status: 416, headers });
    }
    start = Math.max(0, start);
    headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
    return new Response(new Uint8Array(bytes.subarray(start, end + 1)), { status: 206, headers });
  }
  return new Response(new Uint8Array(bytes), { headers });
}

/** Only photos the inbox has for someone (a person, or a group author), never any other address. */
async function avatar(req: Request, src: string): Promise<Response> {
  const store = db();
  const known = store.people.some((p) => p.avatar === src) || Object.values(store.avatars ?? {}).includes(src);
  if (!known) return Response.json({ error: "Photo not found" }, { status: 404 });
  if (src.startsWith("mxc://")) {
    const res = await matrixMedia(store, src, true, 96);
    return serve(req, Buffer.from(await res.arrayBuffer()), res.headers.get("content-type") || "image/jpeg", undefined, false);
  }
  if (!isSlackAvatar(src)) return Response.json({ error: "Photo not found" }, { status: 404 });
  const res = await fetch(src, { signal: AbortSignal.timeout(15_000), redirect: "error" });
  const type = res.headers.get("content-type") ?? "";
  if (!res.ok || !/^image\/(png|jpe?g|gif|webp)$/.test(type)) return Response.json({ error: "Photo not available" }, { status: 404 });
  return serve(req, Buffer.from(await res.arrayBuffer()), type, undefined, false);
}

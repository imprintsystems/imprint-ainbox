// Photos, videos, voice messages and files on messages: what kind each is, and the words a message
// with no caption stands for (chat list preview, drafting, search).
import type { Attachment } from "./types";

export function kindOfMime(mime: string | undefined): Attachment["kind"] {
  const m = (mime ?? "").toLowerCase();
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("audio/")) return "audio";
  return "file";
}

/** "📷 Photo", "🎤 Voice message", "📎 offer.pdf", "📷 3 photos"... */
export function mediaLabel(media: Attachment[]): string {
  if (!media.length) return "";
  const a = media[0];
  if (media.length > 1) {
    const same = media.every((x) => x.kind === a.kind);
    if (same && a.kind === "image") return `📷 ${media.length} photos`;
    if (same && a.kind === "video") return `🎥 ${media.length} videos`;
    return `📎 ${media.length} files`;
  }
  if (a.kind === "image") return "📷 Photo";
  if (a.kind === "video") return "🎥 Video";
  if (a.kind === "audio") return a.voice ? "🎤 Voice message" : `🎵 ${a.name || "Audio"}`;
  return `📎 ${a.name || "File"}`;
}

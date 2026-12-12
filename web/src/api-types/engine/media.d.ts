import type { Attachment } from "./types";
export declare function kindOfMime(mime: string | undefined): Attachment["kind"];
/** "📷 Photo", "🎤 Voice message", "📎 offer.pdf", "📷 3 photos"... */
export declare function mediaLabel(media: Attachment[]): string;

import type { StoredMessage } from "@/db/gmail-db";
import { type EmbeddingsChoice } from "@/settings/providers";
export declare const embeddingsOn: () => boolean;
/** What is embedded for one mail: sender, subject and the first 1,000 characters. */
export declare function mailText(m: Pick<StoredMessage, "from" | "fromName" | "subject" | "text" | "snippet">): string;
export declare function embed(texts: string[], c?: EmbeddingsChoice): Promise<number[][]>;

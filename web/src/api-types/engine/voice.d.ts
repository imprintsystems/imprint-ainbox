import type { WritingContext } from "@/integrations/imprint";
import type { Channel, Person, Store } from "./types";
/** The owner's own words in one message: an email without the quoted mail it answers. */
export declare function ownWords(text: string): string;
/**
 * Up to ten recent messages the owner sent, for style only. skip: messages the draft already sees
 * (the conversation itself). Null with fewer than three, so a new inbox doesn't imitate one stray line.
 */
export declare function ownVoice(store: Store, person: Person, channel: Channel, skip: Set<string>): WritingContext | null;

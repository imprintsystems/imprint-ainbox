import type { Channel, Store } from "@/engine/types";
/** Reply on WhatsApp or LinkedIn: into that person's bridged Matrix room. Simulated while DRY_RUN is on. */
export declare function sendChat(store: Store, channel: Extract<Channel, "whatsapp" | "linkedin">, to: string, text: string): Promise<void>;

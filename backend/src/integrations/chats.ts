import type { Channel, Store } from "@/engine/types";
import { sendText } from "@/matrix/client";
import { demoInbox } from "@/config";
import { deliver } from "./outbound";

/**
 * Reply on WhatsApp or LinkedIn: into that person's bridged Matrix room. Simulated while DRY_RUN is on.
 * `replyTo`: the externalId of a message of that chat ("matrix-<event id>") to quote (WhatsApp).
 */
export async function sendChat(store: Store, channel: Extract<Channel, "whatsapp" | "linkedin">, to: string, text: string, replyTo?: string) {
  // A demo inbox has no bridges: the reply is recorded in Imprint only (config.ts, demoInbox).
  await deliver(store, { channel, to, summary: text.slice(0, 60) }, async () => {
    const route = store.chatRoutes?.[to];
    if (!route?.startsWith("matrix:")) throw new Error(`No ${channel === "whatsapp" ? "WhatsApp" : "LinkedIn"} chat known for ${to}`);
    await sendText(store, route.slice("matrix:".length), text, replyTo?.startsWith("matrix-") ? replyTo.slice("matrix-".length) : undefined);
  }, { simulate: demoInbox() });
}

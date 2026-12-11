import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { emptyStore, replaceStore } from "@/db/store";
import { sendOwn } from "./executor";
import { ingest } from "./stitcher";
import type { Store } from "./types";
import { snapshot } from "./view";

// IMPRINT_DEMO=true: a made-up inbox for showing Imprint, without WhatsApp or LinkedIn bridges.
let store: Store;
beforeEach(() => {
  store = emptyStore();
  store.onboarded = true;
  store.chatRoutes = {};
  replaceStore(store);
  process.env.DRY_RUN = "false";
});
afterEach(() => {
  delete process.env.IMPRINT_DEMO;
  process.env.DRY_RUN = "true";
});

const mia = () => {
  ingest(store, { channel: "whatsapp", direction: "inbound", externalId: "m1", occurredAt: Date.now() - 60_000, text: "Coffee next week?", from: { name: "Mia Keller", phone: "+41790000001" } });
  return store.people[0];
};

describe("demo inbox", () => {
  it("keeps a WhatsApp reply in Imprint, shown in the chat, recorded like a dry run", async () => {
    process.env.IMPRINT_DEMO = "true";
    const p = mia();
    await sendOwn(store, p, "whatsapp", "Sure, Tuesday?");
    expect(store.outbox[0]).toMatchObject({ channel: "whatsapp", dryRun: true });
    expect(store.signals.some((s) => s.direction === "outbound" && s.rawText === "Sure, Tuesday?")).toBe(true);
    const s = snapshot(store);
    expect(s.setup.testMode).toBe(false);
    expect(s.bridges).toMatchObject({ configured: true, whatsapp: { state: "connected" }, linkedin: { state: "connected" } });
  });

  it("changes nothing on a real inbox: without a bridge the send fails", async () => {
    const p = mia();
    await expect(sendOwn(store, p, "whatsapp", "Sure, Tuesday?")).rejects.toThrow(/No WhatsApp chat known/);
  });
});
